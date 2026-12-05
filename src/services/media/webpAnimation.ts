/**
 * webpAnimation.ts
 *
 * Animated WebP support for the sticker pipeline without sharp or ffmpeg's
 * animated decoder.
 *
 * `StickerService` used to hand an animated sticker to ffmpeg for scaling and
 * recompression. That only works when ffmpeg is built with the `webp_anim`
 * decoder (newer than the versions shipped by Debian and several Termux
 * installs), so the same work now goes through `node-webpmux` and
 * `@napi-rs/canvas`, both already runtime dependencies:
 *
 * - node-webpmux parses the animation container and decodes/encodes each
 *   frame's RGBA with its bundled libwebp wasm;
 * - canvas scales each frame independently.
 *
 * Frames keep their original offsets, blend/dispose flags and delays, so the
 * animation is still composed by the client exactly like the source. Scaling
 * each `ANMF` frame instead of flattening the animation also keeps the compact
 * sub-frame encoding WhatsApp uses, which is what makes an oversized sticker
 * fit the audio budget.
 *
 * @author **Carlos G**
 */

import type { Image as WebpImage } from 'node-webpmux';

/** Canvas dimensions of a webp, still or animated. */
export interface WebpSize {
  width: number;
  height: number;
}

/** Constructor of node-webpmux's `Image` class, including its wasm loader. */
interface WebpImageConstructor {
  new (): WebpImage;
  initLib(): Promise<void>;
}

/** Result code returned by node-webpmux's `setFrameData` on success. */
const WEBP_ENCODE_SUCCESS = 0;

/**
 * Loads node-webpmux's CommonJS export from ESM.
 *
 * The package has no ESM entry, so the named export may live either on the
 * namespace or on its default export depending on the Node interop path.
 */
async function loadImageClass(): Promise<WebpImageConstructor> {
  const webp = await import('node-webpmux');
  return webp.default?.Image ?? webp.Image;
}

/**
 * Sets the alpha bit in a saved webp's `VP8X` header.
 *
 * node-webpmux writes the `ALPH` chunk of lossy animation frames but does not
 * flip the `VP8X` alpha flag for them. The data is valid either way, but some
 * clients trust the flag to decide whether to composite the sticker over the
 * chat background, so it is restored here.
 *
 * @param buffer Encoded webp, mutated in place.
 * @returns The same buffer with the alpha flag set when it has a `VP8X` chunk.
 */
export function ensureWebpAlphaFlag(buffer: Buffer): Buffer {
  if (buffer.length < 21) return buffer;
  if (buffer.toString('ascii', 0, 4) !== 'RIFF') return buffer;
  if (buffer.toString('ascii', 8, 12) !== 'WEBP') return buffer;
  if (buffer.toString('ascii', 12, 16) !== 'VP8X') return buffer;
  buffer[20] = (buffer[20] ?? 0) | 0x10;
  return buffer;
}

/**
 * Reads the canvas size of a webp without decoding its pixels.
 *
 * @param buffer Webp bytes.
 * @returns The canvas size, or `null` when the file cannot be parsed.
 */
export async function readWebpSize(buffer: Buffer): Promise<WebpSize | null> {
  try {
    const Image = await loadImageClass();
    const image = new Image();
    await image.load(buffer);
    return image.width > 0 && image.height > 0
      ? { width: image.width, height: image.height }
      : null;
  } catch {
    return null;
  }
}

/**
 * Scales and recompresses an animated webp without relying on ffmpeg.
 *
 * Every `ANMF` frame is decoded, scaled and re-encoded on its own; its `x`/`y`
 * offset is scaled by the same factor. The frame delays and blend/dispose flags
 * are left untouched, so the client still composites the animation the same
 * way. The animation is never enlarged: a sticker smaller than `maxSide` keeps
 * its size.
 *
 * @param buffer Animated webp bytes.
 * @param maxSide Longest side of the target box, in pixels.
 * @param quality libwebp quality (1–100).
 * @returns The scaled and recompressed animation.
 * @throws `WEBP_NOT_ANIMATED` when the input has no animation frames.
 * @throws `WEBP_ENCODE_FAILED` when libwebp rejects a frame.
 */
export async function reencodeWebpAnimation(
  buffer: Buffer,
  maxSide: number,
  quality: number,
): Promise<Buffer> {
  if (!(maxSide > 0)) throw new Error('WEBP_INVALID_SIZE');
  if (!(quality >= 1 && quality <= 100)) throw new Error('WEBP_INVALID_QUALITY');

  const [Image, { createCanvas }] = await Promise.all([
    loadImageClass(),
    import('@napi-rs/canvas'),
  ]);
  await Image.initLib();

  const image = new Image();
  await image.load(buffer);
  const frames = image.frames;
  if (!image.hasAnim || !frames?.length) throw new Error('WEBP_NOT_ANIMATED');

  const scale = Math.min(1, maxSide / image.width, maxSide / image.height);
  const outWidth = Math.max(1, Math.round(image.width * scale));
  const outHeight = Math.max(1, Math.round(image.height * scale));
  let hasAlpha = false;

  for (let index = 0; index < frames.length; index++) {
    const frame = frames[index];
    const frameWidth = Math.max(1, Math.round(frame.width * scale));
    const frameHeight = Math.max(1, Math.round(frame.height * scale));

    const rgba = await image.getFrameData(index);
    const source = createCanvas(frame.width, frame.height);
    const sourceContext = source.getContext('2d');
    const imageData = sourceContext.createImageData(frame.width, frame.height);
    imageData.data.set(rgba);
    sourceContext.putImageData(imageData, 0, 0);

    const output = createCanvas(frameWidth, frameHeight);
    const outputContext = output.getContext('2d');
    outputContext.drawImage(source, 0, 0, frameWidth, frameHeight);
    const scaled = Buffer.from(outputContext.getImageData(0, 0, frameWidth, frameHeight).data);

    const result = await image.setFrameData(index, scaled, {
      width: frameWidth,
      height: frameHeight,
      quality,
    });
    if (result !== WEBP_ENCODE_SUCCESS) {
      throw new Error(`WEBP_ENCODE_FAILED:${result}`);
    }

    frame.x = Math.min(Math.round(frame.x * scale), Math.max(0, outWidth - frameWidth));
    frame.y = Math.min(Math.round(frame.y * scale), Math.max(0, outHeight - frameHeight));
    if (frame.alph || frame.vp8?.alpha || frame.vp8l?.alpha) hasAlpha = true;
  }

  const saved = await image.save(null, { width: outWidth, height: outHeight });
  return hasAlpha ? ensureWebpAlphaFlag(saved) : saved;
}

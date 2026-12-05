/**
 * node-webpmux.d.ts
 *
 * Ambient types for the WebP conversion helper used when sending stickers.
 *
 * The library exposes a pure JavaScript/WebAssembly muxer: `load` parses a
 * still or animated webp, `frames` describes each animation frame, and
 * `getFrameData`/`setFrameData` decode/encode RGBA through its bundled
 * libwebp. `save(null)` returns the encoded buffer instead of writing a file.
 *
 * @author **Carlos G**
 * @created 2026-04-07
 */

declare module 'node-webpmux' {
  /** One frame of an animated webp, as parsed from its `ANMF` chunk. */
  interface Frame {
    x: number;
    y: number;
    width: number;
    height: number;
    /** Frame duration in milliseconds. */
    delay: number;
    /** Whether the frame is alpha-blended over the previous canvas. */
    blend: boolean;
    /** Whether the frame area is cleared before the next frame. */
    dispose: boolean;
    /** Raw alpha plane, when the lossy frame carries one. */
    alph?: { raw: Buffer };
    vp8?: { raw: Buffer; alpha?: boolean };
    vp8l?: { raw: Buffer; alpha?: boolean };
    type?: number;
  }

  interface Animation {
    bgColor: number[];
    loops: number;
    frames: Frame[];
  }

  interface SaveOptions {
    width?: number;
    height?: number;
    frames?: Frame[];
    bgColor?: number[];
    loops?: number;
    exif?: boolean | Buffer;
    iccp?: boolean | Buffer;
    xmp?: boolean | Buffer;
  }

  interface FrameDataOptions {
    width?: number;
    height?: number;
    quality?: number;
    exact?: boolean;
    lossless?: number;
    method?: number;
  }

  class Image {
    /** Raw EXIF payload preserved across conversion. */
    exif: Buffer;
    /** Canvas width of the loaded image. */
    readonly width: number;
    /** Canvas height of the loaded image. */
    readonly height: number;
    readonly hasAnim: boolean;
    readonly hasAlpha: boolean;
    readonly frames: Frame[];
    readonly anim: Animation;

    /** Loads the bundled libwebp wasm used by the RGBA helpers. */
    static initLib(): Promise<void>;

    load(source: Buffer | string): Promise<void>;
    /** Encodes to WebP; a null path returns the bytes rather than writing. */
    save(path: null, options?: SaveOptions): Promise<Buffer>;
    save(path: string, options?: SaveOptions): Promise<void>;
    getFrameData(frameIndex: number): Promise<Buffer>;
    /** Returns an `encodeResults` code: 0 means success. */
    setFrameData(frameIndex: number, data: Buffer, options?: FrameDataOptions): Promise<number>;
  }

  const webpmux: { Image: typeof Image };
  export { Image };
  export default webpmux;
}

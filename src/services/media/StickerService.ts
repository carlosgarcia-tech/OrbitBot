/**
 * StickerService.ts
 *
 * OrbitBot services module exposing `StickerService`, `StickerOptions`.
 *
 * `createSticker` / `imageToSticker` / `videoToSticker` produce the plain
 * webp: static images are scaled to 512px, videos to 320px through a
 * palette. The square is always filled: landscape crops side strips, normal
 * portrait keeps its full height over a blurred copy, and only full vertical
 * sources are cropped top/bottom. Pack metadata is added afterwards by
 * `addExif`.
 *
 * @author **Carlos G**
 */

import {
  writeFileSync,
  readFileSync,
  unlinkSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
} from 'fs';
import { join, resolve } from 'path';
import { spawn } from 'child_process';
import { randomUUID } from 'crypto';
import { AsyncLocalStorage } from 'async_hooks';
import { logError, logger } from '@/utils/logger.js';
import { processSlots } from '@/utils/processSlots.js';
import { runProcess } from '@/utils/runProcess.js';
import {
  DENOISE_FILTERS,
  fitAnimatedSticker,
  HD_PLAN,
  type FitPlan,
  frameDurations,
  type StickerProfile,
} from './animatedStickerFitter.js';
import { ensureWebpAlphaFlag, readWebpSize, reencodeWebpAnimation } from './webpAnimation.js';
import { stickerMetrics, type StickerEngineId, type StickerKind } from './stickerMetrics.js';
import {
  encodeWithFallback,
  img2webpStickerEncoder,
  sidecarStickerEncoder,
} from './stickerEncoder.js';
import {
  getStickerEngineStatus,
  isRustStickerEngineAvailable,
  resolveStickerEngine,
  selectStickerEngine,
  setRustStickerEngineAvailable,
  type StickerEngineMode,
  type StickerEngineStatus,
} from './stickerEngine.js';
import { maybeShadowEncode } from './stickerShadow.js';

export interface AudioStickerOptions {
  /** Image or video that will be the sticker. */
  visual: Buffer;
  /** Optional audio; when missing the video's own track is used. */
  audio?: Buffer;
  maxSeconds?: number;
  /** Favour picture quality over everything else; caps the length at ten seconds. */
  hd?: boolean;
}

export interface AudioStickerParts {
  /** Animated or static webp sticker. */
  sticker: Buffer;
  /** Mono 48 kHz ogg/opus track. */
  audio: Buffer;
  /** Audio duration in whole seconds, shown by WhatsApp (uint32: never below 1). */
  seconds: number;
  /** 64-bar waveform for the audio message. */
  waveform: Buffer;
  width: number;
  height: number;
  isAnimated: boolean;
}

/** Quality settings tried, in order, when a still sticker is over budget. */
const STATIC_RECOMPRESS_QUALITIES = [80, 60, 40] as const;

/** Canvas sizes tried, in order, when an existing sticker is over budget. */
const WEBP_STICKER_SIZES = [512, 320, 256, 192] as const;

/** WebP qualities tried at each canvas size; 1 is the lightest lossy pass. */
const WEBP_STICKER_QUALITIES = [80, 60, 40, 20, 1] as const;

/**
 * Whether a WebP file is an animation rather than a still picture.
 *
 * The animation flag lives in the first payload byte of the `VP8X` chunk, far
 * from the text `ANIM` that also appears in the frame data of a still file.
 *
 * @param buffer WebP bytes to inspect.
 * @returns `true` when the file carries one or more animation frames.
 */
export function isAnimatedWebp(buffer: Buffer): boolean {
  if (buffer.length < 21) return false;
  if (buffer.toString('ascii', 0, 4) !== 'RIFF') return false;
  if (buffer.toString('ascii', 8, 12) !== 'WEBP') return false;
  if (buffer.toString('ascii', 12, 16) !== 'VP8X') return false;
  return ((buffer[20] ?? 0) & 0x02) !== 0;
}

/**
 * Opus bitrate for an audio sticker, by real duration.
 *
 * Longer clips get fewer bits so the audio leaves room for the animation
 * under the sticker budget; short clips keep full quality. Unknown durations
 * fall back to the longest case, because under-budget is worse than muffled.
 *
 * @param seconds Input duration in seconds; `0` means unknown.
 * @returns The libopus `-b:a` value.
 */
export function audioBitrateForSeconds(seconds: number): string {
  if (!(seconds > 0)) return '24k';
  if (seconds <= 10) return '64k';
  if (seconds <= 15) return '48k';
  if (seconds <= 20) return '40k';
  if (seconds <= 30) return '32k';
  if (seconds <= 45) return '28k';
  return '24k';
}

interface FileTypeResult {
  ext: string;
  mime: string;
}
interface FileTypeModule {
  fileTypeFromBuffer?: (buffer: Buffer) => Promise<FileTypeResult | undefined>;
  fromBuffer?: (buffer: Buffer) => Promise<FileTypeResult | undefined>;
  default?: {
    fromBuffer?: (buffer: Buffer) => Promise<FileTypeResult | undefined>;
    fileTypeFromBuffer?: (buffer: Buffer) => Promise<FileTypeResult | undefined>;
  };
}

/** Construction options, mostly for the parity harness and tests. */
export interface StickerServiceOptions {
  /** Forces one engine instead of reading `STICKER_ENGINE`. */
  engine?: StickerEngineMode;
}

export class StickerService {
  private static readonly TEMP_DIR = './data/temp';
  private static readonly STICKER_SIZE = 512;
  /** Animated stickers are 320x320; static ones 512x512. */
  private static readonly VIDEO_STICKER_SIZE = 320;
  /**
   * Content taller than this (height / width) counts as "full vertical" and
   * is cropped to fill the square. Everything else keeps its full height:
   * landscape fills by cropping side strips, portrait fills the sides with a
   * blurred copy. 1.6 sits just below 16:9 vertical (1.78).
   */
  private static readonly CROP_ASPECT_RATIO = 1.6;
  /** WhatsApp rejects animated stickers above ~500KB. */
  private static readonly MAX_VIDEO_STICKER_BYTES = 450 * 1024;
  /**
   * Longest audio sticker. The byte budget is fixed, so every extra second
   * costs picture quality; fifty keeps long clips watchable. The animation
   * follows the audio up to this length.
   */
  private static readonly AUDIO_STICKER_MAX_SECONDS = 50;
  /** Longest `!saudiohd`: ten seconds, so each frame gets as many bytes as possible. */
  private static readonly HD_STICKER_MAX_SECONDS = 10;
  /** Margin for the Opus pre-skip and last-frame padding. */
  private static readonly OPUS_PADDING_SECONDS = 0.02;
  /**
   * Sticker plus audio. 500,000 B is the largest combination sent and played
   * on the phone; a bigger message has not been proven to arrive, so this is
   * the budget the encoder respects until Carlos tests a larger send.
   */
  private static readonly AUDIO_STICKER_MAX_BYTES = 500_000;
  /** Room for the pack EXIF, which `addExif` appends after the budget check. */
  private static readonly EXIF_RESERVE_BYTES = 2048;
  /** Hard limit per spawned process, so a hung one cannot hold a shared slot. */
  private static readonly PROCESS_TIMEOUT_MS = 60_000;

  private readonly engineOverride?: StickerEngineMode;
  /**
   * Per-operation engine attribution. A call starts on `ts` and
   * `assembleFrames` upgrades it to `rust` when the sidecar produced the
   * final rung. AsyncLocalStorage keeps concurrent stickers from leaking their
   * engine into each other's metric sample.
   */
  private readonly engineScope = new AsyncLocalStorage<{ engine: StickerEngineId }>();

  constructor(options: StickerServiceOptions = {}) {
    this.engineOverride = options.engine;
    if (!existsSync(StickerService.TEMP_DIR)) {
      mkdirSync(StickerService.TEMP_DIR, { recursive: true });
    }
  }

  /** Engine for this instance: the override, or the process-wide status. */
  private engineStatus(): StickerEngineStatus {
    if (!this.engineOverride) return getStickerEngineStatus();
    return resolveStickerEngine(this.engineOverride, {
      rustAvailable: isRustStickerEngineAvailable(),
    });
  }

  /** Runs one public operation and attributes the engine that actually ran. */
  private async measureSticker<T>(
    kind: StickerKind,
    inputBytes: number,
    operation: () => Promise<T>,
    outputBytes?: (result: T) => number,
  ): Promise<T> {
    return await this.engineScope.run({ engine: 'ts' }, async () => {
      const result = await stickerMetrics.measure(kind, inputBytes, operation, {
        outputBytes,
        engine: () => this.engineScope.getStore()?.engine ?? 'ts',
      });
      // One line per completed sticker, so the log states which backend
      // actually encoded it instead of only whether the sidecar was ready.
      logger.info(
        `[StickerService] sticker kind=${kind} engine=${this.engineScope.getStore()?.engine ?? 'ts'}`,
      );
      return result;
    });
  }

  /** Records the engine that produced the final rung for this operation. */
  private attributeEngine(engine: StickerEngineId): void {
    const context = this.engineScope.getStore();
    if (context) context.engine = engine;
  }

  private async getFileType(buffer: Buffer): Promise<{ mime: string; ext: string } | null> {
    try {
      const fileType = (await import('file-type')) as FileTypeModule;
      let result: FileTypeResult | undefined;
      if (fileType.fileTypeFromBuffer) result = await fileType.fileTypeFromBuffer(buffer);
      else if (fileType.fromBuffer) result = await fileType.fromBuffer(buffer);
      else if (fileType.default?.fromBuffer) result = await fileType.default.fromBuffer(buffer);
      else if (fileType.default?.fileTypeFromBuffer)
        result = await fileType.default.fileTypeFromBuffer(buffer);
      else return { mime: 'image/jpeg', ext: 'jpg' };
      return result || { mime: 'image/jpeg', ext: 'jpg' };
    } catch {
      return { mime: 'image/jpeg', ext: 'jpg' };
    }
  }

  async createSticker(buffer: Buffer): Promise<Buffer> {
    const type = await this.getFileType(buffer);
    const isVideo = type?.mime.includes('video') || type?.ext === 'gif';
    if (isVideo) return await this.videoToSticker(buffer);
    return await this.imageToSticker(buffer);
  }

  /**
   * Builds the two halves of an audio sticker: webp visual + ogg/opus audio.
   *
   * The track comes from `opts.audio` when supplied, otherwise from the
   * video itself. A silent source throws `NO_AUDIO` so the command can tell
   * the user what is missing instead of sending a sticker with no sound.
   *
   * The visual gets whatever the audio leaves of the shared byte budget, so
   * the two pieces always fit together with room for the pack EXIF.
   */
  async createAudioSticker(opts: AudioStickerOptions): Promise<AudioStickerParts> {
    const inputBytes = opts.audio?.length ?? opts.visual.length;
    return this.measureSticker(
      'audio',
      inputBytes,
      () => this.createAudioStickerInner(opts),
      parts => parts.sticker.length + parts.audio.length,
    );
  }

  private async createAudioStickerInner(opts: AudioStickerOptions): Promise<AudioStickerParts> {
    const lengthLimit = opts.hd
      ? StickerService.HD_STICKER_MAX_SECONDS
      : StickerService.AUDIO_STICKER_MAX_SECONDS;
    const requested = opts.maxSeconds ?? lengthLimit;
    const maxSeconds = opts.hd ? Math.min(requested, lengthLimit) : requested;
    const type = await this.getFileType(opts.visual);
    const isVideo = type?.mime.includes('video') || type?.ext === 'gif';

    const id = randomUUID();
    const src = join(StickerService.TEMP_DIR, `as-src-${id}.bin`);
    const out = join(StickerService.TEMP_DIR, `as-out-${id}.ogg`);

    try {
      if (opts.audio) writeFileSync(src, opts.audio);
      else if (isVideo) writeFileSync(src, opts.visual);
      else throw new Error('NO_AUDIO');

      if (!(await this.hasAudioTrack(src))) throw new Error('NO_AUDIO');

      // The bitrate follows the source length, so a long clip spends its
      // bytes on the animation instead of the track.
      const sourceSeconds = await this.probeDuration(src);
      const audioBitrate = audioBitrateForSeconds(
        sourceSeconds > 0 ? Math.min(sourceSeconds, maxSeconds) : maxSeconds,
      );
      // Opus adds a few milliseconds of padding, so HD cuts slightly early to
      // keep the finished track within its ten seconds.
      const trackSeconds = opts.hd ? maxSeconds - StickerService.OPUS_PADDING_SECONDS : maxSeconds;
      await this.ffmpegOpusProcess(src, out, trackSeconds, audioBitrate);
      const audio = readFileSync(out);
      const { seconds, duration, waveform } = await this.readAudioExtras(out, maxSeconds);

      const budget =
        StickerService.AUDIO_STICKER_MAX_BYTES - audio.length - StickerService.EXIF_RESERVE_BYTES;
      if (budget <= 0) throw new Error('AUDIO_STICKER_TOO_BIG');

      // The visual follows the real track, not the whole-second metadata:
      // a 1.2s clip would otherwise animate for 2s and look looped.
      const sticker = isAnimatedWebp(opts.visual)
        ? await this.webpStickerWithinBudget(opts.visual, budget)
        : isVideo
          ? await this.fitAudioVisual(opts.visual, duration, budget, opts.hd ? HD_PLAN : undefined)
          : await this.imageToStickerWithinBudget(opts.visual, budget);

      if (
        sticker.length + audio.length >
        StickerService.AUDIO_STICKER_MAX_BYTES - StickerService.EXIF_RESERVE_BYTES
      ) {
        throw new Error('AUDIO_STICKER_TOO_BIG');
      }

      const { width, height } = await this.stickerDimensions(sticker);
      return {
        sticker,
        audio,
        seconds,
        waveform,
        width,
        height,
        isAnimated: isAnimatedWebp(sticker),
      };
    } finally {
      this.cleanup(src, out);
    }
  }

  /**
   * Encodes the visual at the best ladder rung that fits `maxBytes`.
   *
   * The visual is written to disk once because ffmpeg reads inputs from
   * files; the temp file is removed whatever the outcome.
   *
   * A visual shorter than the audio is animated only for its own length:
   * stretching it would freeze the last frame, and WhatsApp repeats the loop
   * while the track keeps playing. Encoding fewer frames is also cheaper.
   *
   * @param visual Original image or video bytes.
   * @param seconds Length the animation should cover.
   * @param maxBytes Byte budget left by the audio.
   * @param plan Ladder override; chosen from the length when omitted.
   * @returns The fitted webp sticker.
   * @throws `AUDIO_STICKER_TOO_BIG` when no rung fits.
   */
  private async fitAudioVisual(
    visual: Buffer,
    seconds: number,
    maxBytes: number,
    plan?: FitPlan,
  ): Promise<Buffer> {
    const type = await this.getFileType(visual);
    const input = join(StickerService.TEMP_DIR, `as-visual-${randomUUID()}.${type?.ext || 'mp4'}`);
    try {
      writeFileSync(input, visual);
      // The container can outlast its video (a 2s clip with a 10s track), so
      // the video stream is the real limit; fall back to the container when
      // the stream has no duration metadata.
      const streamSeconds = await this.probeDuration(input, 'v:0');
      const visualSeconds = streamSeconds > 0 ? streamSeconds : await this.probeDuration(input);
      const length = visualSeconds > 0 ? Math.min(seconds, visualSeconds) : seconds;
      let encodes = 0;
      const fitted = await fitAnimatedSticker(
        (profile, atSeconds) => {
          encodes++;
          return this.encodeAnimatedSticker(input, profile, atSeconds);
        },
        length,
        maxBytes,
        plan,
      );
      const { size, fps } = fitted.profile;
      logger.info(
        `[StickerService] !saudio visual: ${size}px at ${fps} fps, ` +
          `q${fitted.quality}, ${encodes} encodes, ${fitted.sticker.length} B`,
      );
      if (fitted.seconds < length) {
        logger.warn(
          `[StickerService] !saudio visual shortened from ${length.toFixed(2)}s ` +
            `to ${fitted.seconds.toFixed(2)}s to fit ${maxBytes} B`,
        );
      }
      return fitted.sticker;
    } finally {
      this.cleanup(input);
    }
  }

  /**
   * Encodes one quality rung with ffmpeg + img2webp.
   *
   * A process slot is held for this rung only, so downloads queued behind a
   * long `!saudio` can run between attempts instead of waiting for the whole
   * search. The rung's temp directory is removed on success and on error.
   *
   * @param input Visual file on disk.
   * @param profile Canvas side, frame rate and quality.
   * @param seconds Length to encode.
   * @returns The encoded webp buffer.
   * @throws `IMG2WEBP_MISSING` when the system binary is not installed.
   */
  private async encodeAnimatedSticker(
    input: string,
    profile: StickerProfile,
    seconds: number,
  ): Promise<Buffer> {
    return await processSlots.run(async () => {
      const dir = join(StickerService.TEMP_DIR, `as-frames-${randomUUID()}`);
      mkdirSync(dir, { recursive: true });
      try {
        const frames = await this.extractFrames(input, profile, seconds, dir);
        const output = resolve(dir, 'sticker.webp');
        await this.assembleFrames(dir, frames, profile, seconds, output);
        return readFileSync(output);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  /**
   * Step 1: extracts one PNG per frame at the rung's size and rate.
   *
   * @param input Visual file on disk.
   * @param profile Canvas side, frame rate and denoise strength.
   * @param seconds Length to extract.
   * @param dir Directory that receives `%05d.png` files.
   * @returns Sorted frame file names, relative to `dir`.
   * @throws When ffmpeg produces no frames at all.
   */
  private async extractFrames(
    input: string,
    profile: StickerProfile,
    seconds: number,
    dir: string,
  ): Promise<string[]> {
    const fit = await this.squareFitFilter(input, profile.size);
    await runProcess(
      'ffmpeg',
      [
        '-y',
        '-t',
        String(seconds),
        '-i',
        input,
        '-vf',
        `fps=${profile.fps},${fit},${DENOISE_FILTERS[profile.denoise]},setsar=1`,
        join(dir, '%05d.png'),
      ],
      { timeoutMs: StickerService.PROCESS_TIMEOUT_MS },
    );

    const frames = readdirSync(dir)
      .filter(name => name.endsWith('.png'))
      .sort();
    if (frames.length === 0) throw new Error('AUDIO_STICKER_ENCODE_FAILED');
    return frames;
  }

  /**
   * Step 2: assembles the frames with the selected WebP encoder and exact
   * per-frame delays.
   *
   * The ladder, the frame extraction and the budget stay in Node; only the
   * encode step swaps. `STICKER_ENGINE=rust` uses the sidecar and falls back
   * to `img2webp` on any failure; `shadow` never changes the output.
   *
   * @param dir Directory holding the frames; also the working directory.
   * @param frames Frame file names, already sorted.
   * @param profile WebP quality and canvas side.
   * @param seconds Exact animation length.
   * @param output Absolute output path.
   * @throws `IMG2WEBP_MISSING` when the TypeScript binary is not installed.
   */
  private async assembleFrames(
    dir: string,
    frames: string[],
    profile: StickerProfile,
    seconds: number,
    output: string,
  ): Promise<void> {
    // Containers such as webm report no video-stream duration, so the frames
    // actually extracted are the last word on how long the visual lasts.
    const totalMs = Math.round(Math.min(seconds, frames.length / profile.fps) * 1000);
    const durations = frameDurations(frames.length, profile.fps, totalMs);

    // A very short clip can leave an extra frame with a zero delay; it is
    // dropped instead of being sent to the encoder.
    const sources = frames
      .map((name, index) => ({ name, delayMs: durations[index] ?? 0 }))
      .filter(frame => frame.delayMs > 0);
    if (sources.length === 0) throw new Error('AUDIO_STICKER_ENCODE_FAILED');

    const status = this.engineStatus();
    const engine = selectStickerEngine(status);
    const request = {
      dir,
      frames: sources,
      quality: profile.quality,
      loop: 0,
      width: profile.size,
      height: profile.size,
    };

    const result = await encodeWithFallback(
      engine === 'rust' ? sidecarStickerEncoder : null,
      img2webpStickerEncoder,
      request,
      {
        onFallback: failure => {
          stickerMetrics.recordFallback(failure.code);
          if (failure.fatal) setRustStickerEngineAvailable(false);
          logger.warn(
            `[StickerService] encoder Rust falló (${failure.code}); usando TS: ${failure.message}`,
          );
        },
      },
    );

    writeFileSync(output, result.buffer);
    this.attributeEngine(result.engine);
    if (status.shadow) maybeShadowEncode(request, result.buffer, true);
  }

  /**
   * Encodes a still visual and recompresses it only if the audio leaves it
   * no room.
   *
   * `imageToSticker` is left untouched for `!sticker`; the extra passes live
   * here so only audio stickers pay for them.
   *
   * @param visual Original image bytes.
   * @param maxBytes Byte budget left by the audio.
   * @returns The webp sticker within budget.
   * @throws `AUDIO_STICKER_TOO_BIG` when even the lowest quality is too big.
   */
  private async imageToStickerWithinBudget(visual: Buffer, maxBytes: number): Promise<Buffer> {
    let sticker = await this.imageToSticker(visual);
    if (sticker.length <= maxBytes) return sticker;

    for (const quality of STATIC_RECOMPRESS_QUALITIES) {
      sticker = await this.recompressStaticWebp(sticker, quality);
      if (sticker.length <= maxBytes) return sticker;
    }
    throw new Error('AUDIO_STICKER_TOO_BIG');
  }

  /**
   * Re-encodes a still webp at a lower quality with ffmpeg.
   *
   * This used to go through sharp, which is not available on Termux. ffmpeg is
   * already a hard requirement of the sticker pipeline, so keeping the
   * recompression there removes a native dependency from the hot path.
   *
   * `-frames:v 1` is deliberate: without it, ffmpeg's webp muxer wraps a
   * single alpha frame in an `ANIM`/`ANMF` container. That container is
   * unreadable by ffmpeg 8's decoder, and `isAnimatedWebp` would mistake the
   * still sticker for an animation.
   *
   * @param buffer Webp bytes to recompress.
   * @param quality libwebp quality (1–100).
   * @returns The recompressed webp.
   */
  private async recompressStaticWebp(buffer: Buffer, quality: number): Promise<Buffer> {
    const input = join(StickerService.TEMP_DIR, `re-${randomUUID()}.webp`);
    const output = join(StickerService.TEMP_DIR, `re-${randomUUID()}.webp`);
    try {
      writeFileSync(input, buffer);
      await runProcess(
        'ffmpeg',
        [
          '-y',
          '-i',
          input,
          '-frames:v',
          '1',
          '-c:v',
          'libwebp',
          '-quality',
          String(quality),
          '-f',
          'webp',
          output,
        ],
        { timeoutMs: StickerService.PROCESS_TIMEOUT_MS },
      );
      return readFileSync(output);
    } finally {
      this.cleanup(input, output);
    }
  }

  /**
   * Keeps an existing animated sticker as the animation, re-encoding it only
   * when the audio leaves it no room.
   *
   * The webp already carries its own frames, timing and alpha, so it is never
   * decoded to a GIF (that would lose the smooth transparency).
   * `reencodeWebpAnimation` composes the frames, scales them inside the target
   * box and writes them back with node-webpmux, preserving the frame count and
   * timing. A sticker that does not fit loses canvas size first, then quality.
   *
   * @param visual Original animated webp bytes.
   * @param maxBytes Byte budget left by the audio.
   * @returns The webp sticker within budget.
   * @throws `AUDIO_STICKER_TOO_BIG` when even the lightest pass is too big.
   */
  private async webpStickerWithinBudget(visual: Buffer, maxBytes: number): Promise<Buffer> {
    if (visual.length <= maxBytes) return visual;

    for (const size of WEBP_STICKER_SIZES) {
      for (const quality of WEBP_STICKER_QUALITIES) {
        const sticker = await reencodeWebpAnimation(visual, size, quality);
        if (sticker.length <= maxBytes) return sticker;
      }
    }
    throw new Error('AUDIO_STICKER_TOO_BIG');
  }

  /**
   * Real canvas size of an encoded sticker.
   *
   * The webp header carries the logical canvas size, so there is no
   * `pageHeight` to unwrap like sharp's stacked-frame metadata. ffprobe stays
   * as a fallback for a file node-webpmux cannot parse.
   *
   * @param sticker Encoded webp.
   * @returns Width and per-frame height in pixels.
   */
  private async stickerDimensions(sticker: Buffer): Promise<{ width: number; height: number }> {
    const parsed = await readWebpSize(sticker);
    if (parsed) return parsed;

    const input = join(StickerService.TEMP_DIR, `dims-${randomUUID()}.webp`);
    try {
      writeFileSync(input, sticker);
      return (await this.probeDimensions(input)) ?? { width: 0, height: 0 };
    } finally {
      this.cleanup(input);
    }
  }

  /**
   * Duration + 64-bar waveform WhatsApp draws for the attached clip.
   *
   * `duration` is the real length (fractional) and drives the animated
   * visual. `seconds` is the wire `AudioMessage.seconds`: a uint32, so a
   * sub-second clip can only report 1 and rounding avoids inflating a 1.2s
   * clip to 2s.
   */
  private async readAudioExtras(
    path: string,
    maxSeconds: number,
  ): Promise<{ seconds: number; duration: number; waveform: Buffer }> {
    const [probed, pcm] = await Promise.all([this.probeDuration(path), this.readPcm(path)]);
    const waveform = StickerService.waveformFromPcm(pcm);
    if (!(probed > 0)) return { seconds: 5, duration: 5, waveform };

    const duration = Math.min(probed, maxSeconds);
    return { seconds: Math.max(1, Math.round(duration)), duration, waveform };
  }

  /**
   * Duration in seconds, of one stream when `selectStream` is given.
   *
   * A container with a short video and a longer audio track reports the
   * audio length as its own, which is not how long the visual can animate.
   *
   * @param path Media file on disk.
   * @param selectStream ffprobe stream selector, e.g. `v:0`.
   * @returns Seconds, or `0` when ffprobe cannot read them.
   */
  private probeDuration(path: string, selectStream?: string): Promise<number> {
    return new Promise(resolve => {
      const probe = spawn('ffprobe', [
        '-v',
        'error',
        ...(selectStream ? ['-select_streams', selectStream] : []),
        '-show_entries',
        selectStream ? 'stream=duration' : 'format=duration',
        '-of',
        'csv=p=0',
        path,
      ]);
      let output = '';
      probe.stdout.on('data', data => {
        output += data.toString();
      });
      probe.on('close', () => resolve(Number.parseFloat(output.trim()) || 0));
      probe.on('error', () => resolve(0));
    });
  }

  /** Raw 8 kHz mono PCM, used only to build the waveform bars. */
  private readPcm(path: string): Promise<Buffer> {
    return new Promise(resolve => {
      const ffmpeg = spawn('ffmpeg', [
        '-v',
        'error',
        '-i',
        path,
        '-ac',
        '1',
        '-ar',
        '8000',
        '-f',
        's16le',
        'pipe:1',
      ]);
      const chunks: Buffer[] = [];
      ffmpeg.stdout.on('data', data => chunks.push(data as Buffer));
      ffmpeg.on('close', code => resolve(code === 0 ? Buffer.concat(chunks) : Buffer.alloc(0)));
      ffmpeg.on('error', () => resolve(Buffer.alloc(0)));
    });
  }

  /** Normalises PCM samples to the 0–100 bars WhatsApp expects. */
  private static waveformFromPcm(pcm: Buffer, bars = 64): Buffer {
    const samples = Math.floor(pcm.length / 2);
    if (samples < bars) return Buffer.alloc(bars, 10);

    const block = Math.floor(samples / bars);
    const raw: number[] = [];
    for (let i = 0; i < bars; i++) {
      let sum = 0;
      for (let j = 0; j < block; j++) sum += Math.abs(pcm.readInt16LE((i * block + j) * 2));
      raw.push(sum / block);
    }

    const scale = Math.max(...raw) > 0 ? 100 / Math.max(...raw) : 1;
    return Buffer.from(raw.map(value => Math.min(100, Math.floor(value * scale))));
  }

  /** True when the file has at least one audio stream. */
  private hasAudioTrack(path: string): Promise<boolean> {
    return new Promise(resolve => {
      const probe = spawn('ffprobe', [
        '-v',
        'error',
        '-select_streams',
        'a:0',
        '-show_entries',
        'stream=codec_type',
        '-of',
        'csv=p=0',
        path,
      ]);
      let output = '';
      probe.stdout.on('data', data => {
        output += data.toString();
      });
      probe.on('close', code => resolve(code === 0 && output.trim() === 'audio'));
      probe.on('error', () => resolve(false));
    });
  }

  /**
   * Re-encodes any audio input to mono 48 kHz opus in an ogg container.
   *
   * `aformat` mixes to mono before the limiter so the mix cannot raise the
   * peak again. Constrained VBR keeps the file size predictable enough to
   * budget the animation; `audio` is the music/speech tuning, not `voip`.
   *
   * @param input Audio (or media with audio) on disk.
   * @param output Ogg/opus destination.
   * @param seconds Most to keep.
   * @param bitrate `-b:a` value chosen by `audioBitrateForSeconds`.
   */
  private ffmpegOpusProcess(
    input: string,
    output: string,
    seconds: number,
    bitrate: string = '32k',
  ): Promise<void> {
    const args = [
      '-y',
      '-i',
      input,
      '-vn',
      '-t',
      String(seconds),
      '-af',
      'aformat=channel_layouts=mono,alimiter=limit=0.7:level=false',
      '-ac',
      '1',
      '-ar',
      '48000',
      '-c:a',
      'libopus',
      '-b:a',
      bitrate,
      '-vbr',
      'constrained',
      '-compression_level',
      '10',
      '-frame_duration',
      '20',
      '-application',
      'audio',
      '-avoid_negative_ts',
      'make_zero',
      '-map_metadata',
      '-1',
      '-f',
      'ogg',
      output,
    ];
    return new Promise((resolve, reject) => {
      const ffmpeg = spawn('ffmpeg', args);
      let stderr = '';
      ffmpeg.stderr.on('data', data => {
        stderr += data.toString();
      });
      ffmpeg.on('close', code => {
        code === 0 ? resolve() : reject(new Error(`FFmpeg audio failed: ${stderr}`));
      });
      ffmpeg.on('error', reject);
    });
  }

  async addExif(buffer: Buffer, pack: string, author: string): Promise<Buffer> {
    return await this.addExifManual(buffer, pack, author);
  }

  private async addExifManual(buffer: Buffer, pack: string, author: string): Promise<Buffer> {
    try {
      const webp = await import('node-webpmux');
      const Image = webp.default?.Image ?? webp.Image;
      const img = new Image();

      const packJson = JSON.stringify({
        'sticker-pack-name': pack,
        'sticker-pack-publisher': author,
        emojis: [''],
      });

      const jsonBuffer = Buffer.from(packJson, 'utf8');

      const exifAttr = Buffer.from([
        0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00,
        0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
      ]);

      const exif = Buffer.concat([exifAttr, jsonBuffer]);
      exif.writeUIntLE(jsonBuffer.length, 14, 4);

      await img.load(buffer);
      img.exif = exif;
      // node-webpmux writes the ALPH chunk of lossy animation frames but does
      // not set the VP8X alpha flag for them; restore it so clients that trust
      // the flag composite the sticker correctly.
      const hasAlpha =
        img.hasAlpha ||
        (img.frames?.some(frame => Boolean(frame.alph || frame.vp8?.alpha || frame.vp8l?.alpha)) ??
          false);
      const saved = await img.save(null);
      return hasAlpha ? ensureWebpAlphaFlag(saved) : saved;
    } catch (e) {
      logError('[StickerService] addExifManual error', e);
      return buffer;
    }
  }

  async imageToSticker(buffer: Buffer): Promise<Buffer> {
    return this.measureSticker('image', buffer.length, () => this.imageToStickerInner(buffer));
  }

  private async imageToStickerInner(buffer: Buffer): Promise<Buffer> {
    const tempInput = join(StickerService.TEMP_DIR, `input-${randomUUID()}.png`);
    const tempOutput = join(StickerService.TEMP_DIR, `output-${randomUUID()}.webp`);
    try {
      writeFileSync(tempInput, buffer);
      await this.ffmpegImageProcess(tempInput, tempOutput);
      const resultBuffer = readFileSync(tempOutput);
      this.cleanup(tempInput, tempOutput);
      return resultBuffer;
    } catch {
      this.cleanup(tempInput, tempOutput);
      logger.warn('[StickerService] FFmpeg falló, usando jimp fallback');
      return await this.imageToStickerJimp(buffer);
    }
  }

  private async ffmpegImageProcess(input: string, output: string): Promise<void> {
    const filter = await this.buildImageFilter(input);
    // `-frames:v 1` keeps alpha images in a plain VP8X+ALPH+VP8 container:
    // without it ffmpeg wraps a single transparent frame in ANIM/ANMF, which
    // older ffmpeg builds cannot decode and `isAnimatedWebp` misclassifies.
    const args = [
      '-y',
      '-i',
      input,
      '-vf',
      filter,
      '-frames:v',
      '1',
      '-c:v',
      'libwebp',
      '-f',
      'webp',
      '-quality',
      '100',
      output,
    ];

    await new Promise<void>((resolve, reject) => {
      const ffmpeg = spawn('ffmpeg', args);
      let stderr = '';
      ffmpeg.stderr.on('data', data => {
        stderr += data.toString();
      });
      ffmpeg.on('close', code => {
        code === 0 ? resolve() : reject(new Error(`FFmpeg failed: ${stderr}`));
      });
      ffmpeg.on('error', reject);
    });
  }

  /** Scale filter for a static sticker: fill the square, blurring side bands. */
  private async buildImageFilter(input: string): Promise<string> {
    const fit = await this.squareFitFilter(input, StickerService.STICKER_SIZE);
    return `${fit},format=rgba,setsar=1`;
  }

  /**
   * Scale filter that fills a `size` square.
   *
   * - Landscape, square or extremely tall: scale up and crop the overflow.
   *   Landscape only loses side strips; extremely tall (full vertical video)
   *   is the one case where the top/bottom may be cropped.
   * - Normal portrait: keep the full height and fill the side gaps with a
   *   blurred copy of the image, so nothing is left blank.
   *
   * Unknown dimensions fall back to the cover crop.
   */
  private async squareFitFilter(input: string, size: number): Promise<string> {
    const scale = `scale=${size}:${size}:flags=lanczos:force_original_aspect_ratio=`;
    const cover = `${scale}increase,crop=${size}:${size}`;
    const dimensions = await this.probeDimensions(input);
    if (!dimensions) return cover;

    const { width, height } = dimensions;
    const blurPortrait = width < height && !StickerService.isExtremelyTall(width, height);
    if (!blurPortrait) return cover;

    // Cheap blur: radius grows with the sticker so the bands read soft.
    const radius = Math.round(size / 20);
    return (
      `split=2[bgsrc][fgsrc];` +
      `[bgsrc]${cover},boxblur=${radius}:2[bg];` +
      `[fgsrc]${scale}decrease[fg];` +
      `[bg][fg]overlay=(W-w)/2:(H-h)/2`
    );
  }

  /** True when cropping to a square is preferable to shrinking the content. */
  private static isExtremelyTall(width: number, height: number): boolean {
    return width > 0 && height / width > StickerService.CROP_ASPECT_RATIO;
  }

  /** First video stream dimensions, or null when ffprobe cannot read them. */
  private probeDimensions(input: string): Promise<{ width: number; height: number } | null> {
    return new Promise(resolve => {
      const probe = spawn('ffprobe', [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=width,height',
        '-of',
        'csv=s=x:p=0',
        input,
      ]);
      let output = '';
      probe.stdout.on('data', data => {
        output += data.toString();
      });
      probe.on('close', () => {
        const [width, height] = output.trim().split('x').map(Number);
        resolve(width > 0 && height > 0 ? { width, height } : null);
      });
      probe.on('error', () => resolve(null));
    });
  }

  private async imageToStickerJimp(buffer: Buffer): Promise<Buffer> {
    const { Jimp } = await import('jimp');
    const image = await Jimp.read(buffer);
    const { width, height } = image.bitmap;

    // Mirror the ffmpeg policy: only extreme heights are cropped; the rest is
    // scaled to fit and ffmpeg adds the transparent padding.
    if (StickerService.isExtremelyTall(width, height)) {
      image.cover({ w: StickerService.STICKER_SIZE, h: StickerService.STICKER_SIZE });
    } else {
      image.scaleToFit({ w: StickerService.STICKER_SIZE, h: StickerService.STICKER_SIZE });
    }

    const tempInput = join(StickerService.TEMP_DIR, `jimp-${randomUUID()}.png`);
    const tempOutput = join(StickerService.TEMP_DIR, `jimp-${randomUUID()}.webp`);

    try {
      const pngBuffer = await image.getBuffer('image/png');
      writeFileSync(tempInput, pngBuffer);
      await this.ffmpegImageProcess(tempInput, tempOutput);
      const result = readFileSync(tempOutput);
      this.cleanup(tempInput, tempOutput);
      return result;
    } catch {
      this.cleanup(tempInput, tempOutput);
      return await image.getBuffer('image/png');
    }
  }

  /**
   * Encodes a video sticker. `seconds` is the most it may run; `maxBytes` the
   * size budget. A short probe estimates the size, so the clip gets encoded
   * once or twice instead of at every quality rung, and only gets shortened
   * when even the lowest quality does not fit.
   */
  async videoToSticker(
    buffer: Buffer,
    seconds = 10,
    maxBytes = StickerService.MAX_VIDEO_STICKER_BYTES,
  ): Promise<Buffer> {
    return this.measureSticker('video', buffer.length, () =>
      this.videoToStickerInner(buffer, seconds, maxBytes),
    );
  }

  private async videoToStickerInner(
    buffer: Buffer,
    seconds: number,
    maxBytes: number,
  ): Promise<Buffer> {
    const type = await this.getFileType(buffer);
    const tempInput = join(StickerService.TEMP_DIR, `video-${randomUUID()}.${type?.ext || 'mp4'}`);
    const outputs: string[] = [];
    const encode = async (fps: number, quality: number, length: number): Promise<Buffer> => {
      const output = join(
        StickerService.TEMP_DIR,
        `sticker-${randomUUID()}-${outputs.length}.webp`,
      );
      outputs.push(output);
      await this.ffmpegVideoProcess(tempInput, output, fps, quality, length);
      return readFileSync(output);
    };

    try {
      writeFileSync(tempInput, buffer);

      // Encoding the whole clip at each rung made detailed videos take over a
      // minute. A 2s probe predicts the full size close enough to pick one.
      const probeSeconds = Math.min(2, seconds);
      const probe = await encode(15, 70, probeSeconds);
      const rate = probe.length / probeSeconds;

      // q45 is ~0.65 of q70 and q20 ~0.38 on detailed footage; when even that
      // does not fit, shorten the clip instead of spending another pass.
      let fps = 15;
      let quality = 70;
      let length = seconds;
      if (rate * seconds > maxBytes) {
        if (rate * 0.65 * seconds <= maxBytes) {
          quality = 45;
        } else if (rate * 0.38 * seconds <= maxBytes) {
          fps = 12;
          quality = 25;
        } else {
          fps = 12;
          quality = 20;
          length = Math.min(seconds, Math.max(2, Math.floor((maxBytes / (rate * 0.38)) * 0.9)));
        }
      }

      let result =
        length === probeSeconds && fps === 15 && quality === 70
          ? probe
          : await encode(fps, quality, length);

      // Still over budget: shorten at the cheapest setting and re-measure,
      // because encoded size does not scale linearly with duration.
      for (let attempt = 0; attempt < 2 && result.length > maxBytes; attempt++) {
        const ratio = Math.min(0.85, (maxBytes / result.length) * 0.9);
        const fitted = Math.max(2, Math.floor(length * ratio));
        if (fitted >= length) break;
        length = fitted;
        result = await encode(12, 20, length);
      }
      return result;
    } finally {
      this.cleanup(tempInput, ...outputs);
    }
  }

  private async ffmpegVideoProcess(
    input: string,
    output: string,
    fps = 15,
    qscale = 75,
    seconds = 10,
  ): Promise<void> {
    const fit = await this.squareFitFilter(input, StickerService.VIDEO_STICKER_SIZE);
    const filter =
      `${fit},fps=${fps}` +
      ',split [a][b]; [a] palettegen=reserve_transparent=on:transparency_color=ffffff [p]; [b][p] paletteuse';

    // Input-side cut: palettegen otherwise swallows the WHOLE video
    // building its palette, so long videos blew the command timeout.
    const inputs = ['-t', String(seconds), '-i', input];

    const args = [
      '-y',
      ...inputs,
      '-vf',
      filter,
      '-vcodec',
      'libwebp',
      '-lossless',
      '0',
      '-qscale',
      String(qscale),
      '-preset',
      'default',
      '-loop',
      '0',
      '-an',
      // ffmpeg 5.1+ renamed -vsync to -fps_mode, and ffmpeg 9 removed the old
      // flag entirely. `passthrough` is the equivalent of the old `-vsync 0`.
      '-fps_mode',
      'passthrough',
      '-t',
      String(seconds),
      output,
    ];

    return new Promise((resolve, reject) => {
      const ffmpeg = spawn('ffmpeg', args);
      let stderr = '';
      ffmpeg.stderr.on('data', data => {
        stderr += data.toString();
      });
      ffmpeg.on('close', code => {
        code === 0 ? resolve() : reject(new Error(`FFmpeg video failed: ${stderr}`));
      });
      ffmpeg.on('error', reject);
    });
  }

  private cleanup(...files: string[]): void {
    files.forEach(file => {
      try {
        if (existsSync(file)) unlinkSync(file);
      } catch (error) {
        logger.debug(`[StickerService] No se pudo eliminar el temporal ${file}:`, error);
      }
    });
  }

  async checkFFmpeg(): Promise<boolean> {
    return new Promise(resolve => {
      const ffmpeg = spawn('ffmpeg', ['-version']);
      ffmpeg.on('close', code => resolve(code === 0));
      ffmpeg.on('error', error => {
        // checkFFmpeg returns false by design, but the reason (missing binary,
        // lack of permissions) used to be completely invisible.
        logger.debug(`[StickerService] ffmpeg probe failed: ${error.message}`);
        resolve(false);
      });
    });
  }
}

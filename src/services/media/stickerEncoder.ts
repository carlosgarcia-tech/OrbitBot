/**
 * stickerEncoder.ts
 *
 * The two interchangeable WebP encoders used by the animated-sticker ladder.
 *
 * `Img2WebpEncoder` keeps the TypeScript path exactly as it was: the frames
 * are already on disk, so it runs `img2webp` with the same flags. The
 * `SidecarStickerEncoder` sends those PNGs to the Rust process and receives
 * the WebP back. The ladder, frame extraction and budgets stay in Node; only
 * the encode step swaps.
 *
 * @author **Carlos G**
 * @created 2026-12-05
 */

import { readFileSync } from 'fs';
import { readFile } from 'fs/promises';
import { join, resolve } from 'path';
import { logger } from '@/utils/logger.js';
import { runProcess } from '@/utils/runProcess.js';
import type { StickerEngineId } from './stickerMetrics.js';
import { stickerSidecar, StickerSidecarError } from './stickerSidecarClient.js';

/** One PNG frame, already extracted at the rung's size and rate. */
export interface EncodedFrameSource {
  /** File name inside `dir`. */
  name: string;
  /** How long the frame stays on screen. */
  delayMs: number;
}

/** Everything an encoder needs for one rung. */
export interface AnimationEncodeRequest {
  /** Directory that holds the PNG frames. */
  dir: string;
  frames: EncodedFrameSource[];
  /** WebP quality, 0-100. */
  quality: number;
  /** 0 for infinite loop. */
  loop?: number;
  /** Canvas width; frames must match. */
  width: number;
  /** Canvas height; frames must match. */
  height: number;
}

/** Encoder backend contract. */
export interface AnimationEncoder {
  readonly id: StickerEngineId;
  encode(request: AnimationEncodeRequest): Promise<Buffer>;
}

/** Failures reported to the caller so it can update availability metrics. */
export interface EncoderFallback {
  code: string;
  message: string;
  fatal: boolean;
}

export interface EncodeWithFallbackHooks {
  onFallback?: (failure: EncoderFallback) => void;
}

export interface EncodeWithFallbackResult {
  buffer: Buffer;
  engine: StickerEngineId;
  fallbackCode?: string;
}

/** Hard limit for one img2webp invocation. */
const IMG2WEBP_TIMEOUT_MS = 60_000;

/** TypeScript encoder: the existing `img2webp` subprocess. */
export class Img2WebpEncoder implements AnimationEncoder {
  readonly id: StickerEngineId = 'ts';

  async encode(request: AnimationEncodeRequest): Promise<Buffer> {
    // The caller may pass a relative directory; `img2webp` runs with that
    // directory as its cwd, so a relative `-o` would resolve twice.
    const output = resolve(request.dir, 'sticker.webp');
    const args = ['-loop', String(request.loop ?? 0), '-min_size'];
    for (const frame of request.frames) {
      args.push(
        '-lossy',
        '-q',
        String(request.quality),
        '-m',
        '4',
        '-d',
        String(frame.delayMs),
        frame.name,
      );
    }
    args.push('-o', output);

    try {
      await runProcess('img2webp', args, {
        cwd: request.dir,
        timeoutMs: IMG2WEBP_TIMEOUT_MS,
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        logger.error('[StickerService] img2webp no está instalado: !saudio no puede animar');
        throw new Error('IMG2WEBP_MISSING');
      }
      throw error;
    }
    return readFileSync(output);
  }
}

/** Rust encoder: reads the PNGs and delegates to the sidecar client. */
export class SidecarStickerEncoder implements AnimationEncoder {
  readonly id: StickerEngineId = 'rust';

  async encode(request: AnimationEncodeRequest): Promise<Buffer> {
    const frames = await Promise.all(
      request.frames.map(async frame => ({
        data: await readFile(join(request.dir, frame.name)),
        delayMs: frame.delayMs,
      })),
    );
    return stickerSidecar.encode({
      frames,
      quality: request.quality,
      loop: request.loop ?? 0,
      width: request.width,
      height: request.height,
    });
  }
}

/** Shared stateless encoders. */
export const img2webpStickerEncoder = new Img2WebpEncoder();
export const sidecarStickerEncoder = new SidecarStickerEncoder();

/**
 * Tries Rust when it is selected and falls back to TypeScript on any error.
 *
 * @param rust Encoder to try, or null to use TypeScript directly.
 * @param ts TypeScript encoder, always available.
 * @param request Rung to encode.
 * @param hooks Receives the fallback reason before TS runs.
 * @returns The encoded buffer and the engine that produced it.
 */
export async function encodeWithFallback(
  rust: AnimationEncoder | null,
  ts: AnimationEncoder,
  request: AnimationEncodeRequest,
  hooks: EncodeWithFallbackHooks = {},
): Promise<EncodeWithFallbackResult> {
  if (rust) {
    try {
      return { buffer: await rust.encode(request), engine: rust.id };
    } catch (error) {
      const failure = describeFailure(error);
      hooks.onFallback?.(failure);
      return {
        buffer: await ts.encode(request),
        engine: ts.id,
        fallbackCode: failure.code,
      };
    }
  }
  return { buffer: await ts.encode(request), engine: ts.id };
}

/** Maps sidecar and filesystem errors to the fallback contract. */
function describeFailure(error: unknown): EncoderFallback {
  if (error instanceof StickerSidecarError) {
    return { code: error.code, message: error.message, fatal: error.fatal };
  }
  const code = (error as NodeJS.ErrnoException).code;
  return {
    code: typeof code === 'string' && code.length > 0 ? code : 'E_ENCODE',
    message: error instanceof Error ? error.message : String(error),
    fatal: false,
  };
}

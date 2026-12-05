/**
 * stickerShadow.ts
 *
 * Shadow-mode sampling: the user keeps the TypeScript output while a small
 * fraction of rungs is re-encoded by Rust and compared in the background.
 *
 * The comparison is deliberately cheap by default (size, hash and latency).
 * Setting `STICKER_SHADOW_SSIM=true` adds the ffmpeg SSIM pass used by the
 * parity harness. Failures never affect the sticker being sent.
 *
 * @author **Carlos G**
 * @created 2026-12-05
 */

import { readFileSync } from 'fs';
import { join } from 'path';
import { env } from '@/config/env.js';
import { logger } from '@/utils/logger.js';
import type { AnimationEncodeRequest } from './stickerEncoder.js';
import { getStickerEngineStatus } from './stickerEngine.js';
import { percentile } from './stickerMetrics.js';
import { compareStickerBuffers, sha256, sizeRatio } from './stickerParity.js';
import { stickerSidecar, type StickerFrame } from './stickerSidecarClient.js';

/** One sampled Rust-vs-TS comparison. */
export interface ShadowSample {
  ok: boolean;
  sizeRatio: number;
  hashEqual: boolean;
  ssim: number | null;
  tsBytes: number;
  rustBytes: number;
  rustDurationMs: number;
  error?: string;
  at: number;
}

/** Aggregated shadow results exposed by the panel. */
export interface ShadowSnapshot {
  samples: number;
  failures: number;
  sizeRatio: { p50: number; p95: number; max: number };
  ssim: { p50: number; p95: number } | null;
  hashEqualRate: number;
}

const WINDOW_SIZE = 200;
let inFlight = false;

/** Bounded shadow collector; the panel reads the same instance. */
export class StickerShadowCollector {
  private readonly samples: ShadowSample[] = [];

  record(sample: ShadowSample): void {
    this.samples.push(sample);
    if (this.samples.length > WINDOW_SIZE)
      this.samples.splice(0, this.samples.length - WINDOW_SIZE);
  }

  snapshot(): ShadowSnapshot {
    const total = this.samples.length;
    if (total === 0) {
      return {
        samples: 0,
        failures: 0,
        sizeRatio: { p50: 0, p95: 0, max: 0 },
        ssim: null,
        hashEqualRate: 0,
      };
    }
    const ratios = this.samples.map(sample => sample.sizeRatio);
    const ssims = this.samples
      .map(sample => sample.ssim)
      .filter((value): value is number => value !== null);
    return {
      samples: total,
      failures: this.samples.filter(sample => !sample.ok).length,
      sizeRatio: {
        p50: percentile(ratios, 50),
        p95: percentile(ratios, 95),
        max: Math.max(...ratios),
      },
      ssim: ssims.length > 0 ? { p50: percentile(ssims, 50), p95: percentile(ssims, 95) } : null,
      hashEqualRate: this.samples.filter(sample => sample.hashEqual).length / total,
    };
  }

  reset(): void {
    this.samples.length = 0;
  }
}

/** Process-wide collector. */
export const stickerShadow = new StickerShadowCollector();

/**
 * Samples one rung when shadow mode is on and the dice agree.
 *
 * The PNGs are read synchronously before the function returns, because the
 * caller deletes the rung directory as soon as the TS output is ready. The
 * comparison itself runs detached, so the sticker is never delayed.
 */
export function maybeShadowEncode(
  request: AnimationEncodeRequest,
  typescriptOutput: Buffer,
  enabled: boolean = getStickerEngineStatus().shadow,
): void {
  if (!enabled || inFlight) return;
  if (Math.random() >= env.STICKER_SHADOW_RATE) return;

  let frames: StickerFrame[];
  try {
    frames = request.frames.map(frame => ({
      data: readFileSync(join(request.dir, frame.name)),
      delayMs: frame.delayMs,
    }));
  } catch (error) {
    recordFailure(typescriptOutput, 0, errorMessage(error));
    return;
  }

  inFlight = true;
  void runShadow(request, frames, typescriptOutput).finally(() => {
    inFlight = false;
  });
}

/** Encodes with Rust and records the comparison, swallowing every error. */
async function runShadow(
  request: AnimationEncodeRequest,
  frames: StickerFrame[],
  typescriptOutput: Buffer,
): Promise<void> {
  const started = performance.now();
  try {
    const rustOutput = await stickerSidecar.encode({
      frames,
      quality: request.quality,
      loop: request.loop ?? 0,
      width: request.width,
      height: request.height,
    });
    stickerShadow.record(
      await buildSample(typescriptOutput, rustOutput, performance.now() - started),
    );
  } catch (error) {
    recordFailure(typescriptOutput, performance.now() - started, errorMessage(error));
    logger.debug(`[sticker-shadow] comparación fallida: ${errorMessage(error)}`);
  }
}

/** Records a shadow failure without touching the user-visible sticker. */
function recordFailure(typescriptOutput: Buffer, durationMs: number, error: string): void {
  stickerShadow.record({
    ok: false,
    sizeRatio: 1,
    hashEqual: false,
    ssim: null,
    tsBytes: typescriptOutput.length,
    rustBytes: 0,
    rustDurationMs: durationMs,
    error,
    at: Date.now(),
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Builds a sample, adding SSIM only when explicitly enabled. */
async function buildSample(
  typescriptOutput: Buffer,
  rustOutput: Buffer,
  rustDurationMs: number,
): Promise<ShadowSample> {
  const ratio = sizeRatio(typescriptOutput.length, rustOutput.length);
  const hashEqual = sha256(typescriptOutput) === sha256(rustOutput);
  let ssim: number | null = null;
  let ok = true;

  if (env.STICKER_SHADOW_SSIM && !hashEqual) {
    const comparison = await compareStickerBuffers(typescriptOutput, rustOutput, 'shadow');
    ssim = comparison.ssim;
    ok = comparison.ok;
  }

  return {
    ok,
    sizeRatio: ratio,
    hashEqual,
    ssim,
    tsBytes: typescriptOutput.length,
    rustBytes: rustOutput.length,
    rustDurationMs,
    at: Date.now(),
  };
}

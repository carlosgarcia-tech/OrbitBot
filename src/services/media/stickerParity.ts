/**
 * stickerParity.ts
 *
 * Compares two encoded stickers for the Rust-vs-TypeScript parity harness.
 *
 * The report covers the three dimensions the roadmap asks for:
 *
 * - **Bytes:** SHA-256 and size ratio. Byte equality is reported but not
 *   required, because libwebp output varies between versions and platforms.
 * - **Duration:** animated WebP durations come from `node-webpmux` (no ffmpeg
 *   animated-WebP decoder needed); audio containers fall back to ffprobe.
 * - **SSIM:** ffmpeg's `ssim` filter over the decoded frames, with a
 *   configurable minimum.
 *
 * @author **Carlos G**
 * @created 2026-12-04
 */

import { spawnSync } from 'child_process';
import { createHash } from 'crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

/** Metadata extracted from one encoded output. */
export interface ParitySide {
  bytes: number;
  sha256: string;
  width?: number;
  height?: number;
  durationMs?: number;
  frames?: number;
  animated?: boolean;
  hasAlpha?: boolean;
}

/** Acceptance thresholds for a parity comparison. */
export interface ParityThresholds {
  /** Minimum structural similarity (0-1). */
  minSsim: number;
  /** Maximum duration difference, in milliseconds. */
  maxDurationDeltaMs: number;
  /** Maximum relative size difference (0-1). */
  maxSizeRatio: number;
}

/** Defaults chosen for lossy encoder comparisons, not byte-identical output. */
export const DEFAULT_PARITY_THRESHOLDS: ParityThresholds = {
  minSsim: 0.995,
  maxDurationDeltaMs: 50,
  maxSizeRatio: 0.15,
};

/** Outcome of comparing two sticker buffers. */
export interface ParityComparison {
  label: string;
  ok: boolean;
  /** Human-readable failures; empty when `ok` is true. */
  reasons: string[];
  /** True when both outputs are byte-identical. */
  hashEqual: boolean;
  /** Null when SSIM does not apply (audio) or ffmpeg cannot decode the input. */
  ssim: number | null;
  sizeRatio: number;
  a: ParitySide;
  b: ParitySide;
}

interface WebpProbe {
  width: number;
  height: number;
  durationMs: number;
  frames: number;
  animated: boolean;
  hasAlpha: boolean;
}

/** SHA-256 in hex. */
export function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

/** Reads canvas size, frame count and total delay from a WebP buffer. */
export async function probeWebp(buffer: Buffer): Promise<WebpProbe | null> {
  try {
    const webp = await import('node-webpmux');
    const Image = webp.default?.Image ?? webp.Image;
    await Image.initLib();
    const image = new Image();
    await image.load(buffer);
    const frames = image.frames ?? [];
    return {
      width: image.width,
      height: image.height,
      durationMs: frames.reduce((sum, frame) => sum + (frame.delay || 0), 0),
      frames: frames.length,
      animated: image.hasAnim,
      hasAlpha: Boolean(image.hasAlpha),
    };
  } catch {
    return null;
  }
}

/** Duration of a media file via ffprobe, or null when it cannot be read. */
export function probeDurationMs(path: string): number | null {
  const result = spawnSync(
    'ffprobe',
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', path],
    { encoding: 'utf-8' },
  );
  if (result.status !== 0) return null;

  const seconds = Number.parseFloat((result.stdout ?? '').trim());
  return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : null;
}

/**
 * Structural similarity of two media files through ffmpeg.
 *
 * @returns The aggregate `All` value, or an error message when ffmpeg is
 *   missing, the inputs differ in size, or the filter cannot decode them.
 */
export function computeSsim(aPath: string, bPath: string): { ssim: number | null; error?: string } {
  const result = spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-nostdin',
      '-v',
      'info',
      '-i',
      aPath,
      '-i',
      bPath,
      '-lavfi',
      '[0:v][1:v]ssim',
      '-f',
      'null',
      '-',
    ],
    { encoding: 'utf-8' },
  );

  if (result.error) return { ssim: null, error: `ffmpeg unavailable: ${result.error.message}` };
  const output = `${result.stderr ?? ''}\n${result.stdout ?? ''}`;
  const match = /All:([0-9.]+)/.exec(output);
  if (match) {
    const value = Number.parseFloat(match[1] ?? '');
    return Number.isFinite(value) ? { ssim: value } : { ssim: null, error: 'unparsable SSIM' };
  }
  if (result.status !== 0) {
    return { ssim: null, error: output.trim().split('\n').slice(-1)[0] || 'ffmpeg failed' };
  }
  return { ssim: null, error: 'SSIM not reported' };
}

/** Writes both buffers to a temp dir and compares them with ffmpeg. */
function ssimOfBuffers(a: Buffer, b: Buffer): { ssim: number | null; error?: string } {
  const dir = mkdtempSync(join(tmpdir(), 'orbit-ssim-'));
  try {
    const aPath = join(dir, 'a.webp');
    const bPath = join(dir, 'b.webp');
    writeFileSync(aPath, a);
    writeFileSync(bPath, b);
    return computeSsim(aPath, bPath);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Relative size difference, 0 when both are empty. */
export function sizeRatio(a: number, b: number): number {
  const largest = Math.max(a, b);
  return largest === 0 ? 0 : Math.abs(a - b) / largest;
}

/**
 * Builds the left/right metadata for the report.
 *
 * WebP gets parsed with node-webpmux; anything else (audio) gets a duration
 * probe through ffprobe.
 */
async function describe(buffer: Buffer, path?: string): Promise<ParitySide> {
  const side: ParitySide = { bytes: buffer.length, sha256: sha256(buffer) };
  const webp = await probeWebp(buffer);
  if (webp) {
    return { ...side, ...webp };
  }

  const durationMs = path ? probeDurationMs(path) : null;
  return durationMs === null ? side : { ...side, durationMs };
}

/**
 * Compares two encoded stickers.
 *
 * @param a First output (the reference, normally the TS engine).
 * @param b Second output (the candidate, normally Rust).
 * @param label File name or fixture id used in reports.
 * @param thresholds Overrides for the default acceptance thresholds.
 * @param paths Optional on-disk paths, used for audio duration probes.
 */
export async function compareStickerBuffers(
  a: Buffer,
  b: Buffer,
  label: string,
  thresholds: Partial<ParityThresholds> = {},
  paths: { a?: string; b?: string } = {},
): Promise<ParityComparison> {
  const limits = { ...DEFAULT_PARITY_THRESHOLDS, ...thresholds };
  const [sideA, sideB] = await Promise.all([describe(a, paths.a), describe(b, paths.b)]);
  const reasons: string[] = [];
  const hashEqual = sideA.sha256 === sideB.sha256;
  const ratio = sizeRatio(sideA.bytes, sideB.bytes);

  if (sideA.width !== undefined && sideB.width !== undefined) {
    if (sideA.width !== sideB.width || sideA.height !== sideB.height) {
      reasons.push(`dimensions ${sideA.width}x${sideA.height} != ${sideB.width}x${sideB.height}`);
    }
  }

  if (
    sideA.durationMs !== undefined &&
    sideB.durationMs !== undefined &&
    sideA.durationMs > 0 &&
    sideB.durationMs > 0
  ) {
    const delta = Math.abs(sideA.durationMs - sideB.durationMs);
    if (delta > limits.maxDurationDeltaMs) {
      reasons.push(`duration delta ${delta}ms > ${limits.maxDurationDeltaMs}ms`);
    }
  }

  if (ratio > limits.maxSizeRatio) {
    reasons.push(`size ratio ${(ratio * 100).toFixed(1)}% > ${limits.maxSizeRatio * 100}%`);
  }

  let ssim: number | null = null;
  const isWebp = sideA.width !== undefined && sideB.width !== undefined;
  if (isWebp) {
    if (hashEqual) {
      ssim = 1;
    } else {
      const result = ssimOfBuffers(a, b);
      ssim = result.ssim;
      if (result.ssim === null) {
        reasons.push(`ssim unavailable: ${result.error}`);
      } else if (result.ssim < limits.minSsim) {
        reasons.push(`ssim ${result.ssim.toFixed(4)} < ${limits.minSsim}`);
      }
    }
  }

  return {
    label,
    ok: reasons.length === 0,
    reasons,
    hashEqual,
    ssim,
    sizeRatio: ratio,
    a: sideA,
    b: sideB,
  };
}

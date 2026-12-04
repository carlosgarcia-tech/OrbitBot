/**
 * StickerService.webp.test.ts
 *
 * Regression tests for the ffmpeg-only webp re-encoding that replaced sharp:
 * static recompression, animated resize (keeping frames and timing) and
 * dimension probing.
 *
 * @author **Carlos G**
 */

import { spawnSync } from 'child_process';
import { describe, expect, it } from 'vitest';
import { StickerService } from '@/services/media/StickerService.js';
import {
  dimensions,
  pixel,
  solidWebp,
  transparentPng,
  webpAnimationDuration,
  webpFrameDelays,
} from '../../helpers/image.js';

/** Narrow view over the private ffmpeg helpers, which have no public caller. */
interface StickerInternals {
  recompressStaticWebp(buffer: Buffer, quality: number): Promise<Buffer>;
  reencodeAnimatedWebp(buffer: Buffer, size: number, quality: number): Promise<Buffer>;
  stickerDimensions(buffer: Buffer): Promise<{ width: number; height: number }>;
  webpStickerWithinBudget(buffer: Buffer, maxBytes: number): Promise<Buffer>;
}

const internals = new StickerService() as unknown as StickerInternals;
const service = new StickerService();

/** Noisy still webp: a solid colour would compress to the same bytes at any quality. */
function noisyWebp(width: number, height: number): Buffer {
  const result = spawnSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    `testsrc=size=${width}x${height}:duration=0.1`,
    '-frames:v',
    '1',
    '-c:v',
    'libwebp',
    '-quality',
    '100',
    '-f',
    'webp',
    'pipe:1',
  ]);
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.toString());
  return result.stdout;
}

/** Animated webp with a fixed frame count and rate. */
function animatedWebp(
  width: number,
  height: number,
  frames: number,
  fps: number,
  quality = 80,
): Buffer {
  const result = spawnSync('ffmpeg', [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    `testsrc=size=${width}x${height}:rate=${fps}:duration=${frames / fps}`,
    '-c:v',
    'libwebp_anim',
    '-quality',
    String(quality),
    '-loop',
    '0',
    '-f',
    'webp',
    'pipe:1',
  ]);
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.toString());
  return result.stdout;
}

describe('StickerService webp helpers (ffmpeg)', () => {
  it('recompresses a still webp without changing its dimensions', async () => {
    const original = noisyWebp(128, 128);
    const recompressed = await internals.recompressStaticWebp(original, 20);

    expect(recompressed.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(recompressed.subarray(8, 12).toString('ascii')).toBe('WEBP');
    expect(await dimensions(recompressed)).toEqual({ width: 128, height: 128 });
    expect(recompressed.length).toBeLessThan(original.length);
  });

  it('scales an animation down while keeping every frame and its duration', async () => {
    const original = animatedWebp(64, 64, 10, 5);
    const resized = await internals.reencodeAnimatedWebp(original, 32, 60);

    expect(await dimensions(resized)).toEqual({ width: 32, height: 32 });
    expect(webpFrameDelays(resized)).toHaveLength(webpFrameDelays(original).length);
    expect(webpAnimationDuration(resized)).toBe(webpAnimationDuration(original));
  });

  it('does not enlarge an animation smaller than the target box', async () => {
    const original = animatedWebp(16, 16, 4, 5);
    const resized = await internals.reencodeAnimatedWebp(original, 512, 80);

    expect(await dimensions(resized)).toEqual({ width: 16, height: 16 });
  });

  it('reads still and animated dimensions with ffprobe', async () => {
    expect(await internals.stickerDimensions(solidWebp(40, 30, '#123456'))).toEqual({
      width: 40,
      height: 30,
    });
    expect(await internals.stickerDimensions(animatedWebp(48, 32, 5, 5))).toEqual({
      width: 48,
      height: 32,
    });
  });

  it('keeps transparency when recompressing a still sticker', async () => {
    const sticker = await service.imageToSticker(transparentPng(64, 64, '#ff0000'));
    const recompressed = await internals.recompressStaticWebp(sticker, 20);

    expect((await pixel(recompressed, 0, 0)).a).toBeLessThan(40);
    expect((await pixel(recompressed, 256, 256)).a).toBeGreaterThan(200);
  });

  it('re-encodes an animated sticker until it fits the audio budget', async () => {
    const original = animatedWebp(256, 256, 20, 10, 100);
    const budget = 8_000;
    expect(original.length).toBeGreaterThan(budget);

    const fitted = await internals.webpStickerWithinBudget(original, budget);

    expect(fitted.length).toBeLessThanOrEqual(budget);
    expect(webpFrameDelays(fitted).length).toBeGreaterThan(0);
    expect(webpAnimationDuration(fitted)).toBeGreaterThan(0);
  });
});

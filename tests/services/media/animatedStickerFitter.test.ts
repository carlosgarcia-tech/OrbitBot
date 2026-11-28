/**
 * animatedStickerFitter.test.ts
 *
 * Unit tests for the quality-ladder search: it must pick the heaviest rung
 * that fits, spend at most four full-length encodes, and only shorten when
 * nothing fits. A fake encoder keeps this suite free of ffmpeg.
 */

import { describe, it, expect } from 'vitest';
import {
  fitAnimatedSticker,
  frameDurations,
  STICKER_LADDER,
  type EncodeSticker,
  type StickerProfile,
} from '@/services/media/animatedStickerFitter.js';

/** Encoder whose output grows linearly with the duration and the rung's base size. */
function makeEncoder(
  baseSizes: number[],
  calls: Array<{ profile: StickerProfile; seconds: number }> = [],
): EncodeSticker {
  return async (profile, seconds) => {
    calls.push({ profile, seconds });
    const index = STICKER_LADDER.indexOf(profile);
    const last = baseSizes[baseSizes.length - 1] ?? 0;
    const base = baseSizes[index] ?? last;
    return Buffer.alloc(Math.round(base * seconds));
  };
}

/** Ladder-shaped sizes: each rung lighter than the previous one. */
const DESCENDING_SIZES = [1000, 900, 800, 700, 600, 500, 400, 300, 200, 150, 100, 80, 60];

describe('fitAnimatedSticker', () => {
  it('picks the heaviest rung that fits when only part of the ladder fits', async () => {
    const encoder = makeEncoder(DESCENDING_SIZES);

    const fitted = await fitAnimatedSticker(encoder, 1, 700);

    expect(fitted.profile).toBe(STICKER_LADDER[3]);
    expect(fitted.sticker.length).toBe(700);
  });

  it('spends at most four full-length encodes', async () => {
    const calls: Array<{ profile: StickerProfile; seconds: number }> = [];
    const encoder = makeEncoder(DESCENDING_SIZES, calls);

    await fitAnimatedSticker(encoder, 1, 700);

    expect(calls.length).toBeLessThanOrEqual(4);
    expect(calls.every(call => call.seconds === 1)).toBe(true);
  });

  it('takes the first rung when the whole ladder fits', async () => {
    const fitted = await fitAnimatedSticker(makeEncoder(DESCENDING_SIZES), 10, 50_000);

    expect(fitted.profile).toBe(STICKER_LADDER[0]);
    expect(fitted.seconds).toBe(10);
  });

  it('shortens the clip when no rung fits at full length', async () => {
    const encoder = makeEncoder(DESCENDING_SIZES);

    const fitted = await fitAnimatedSticker(encoder, 20, 1000);

    expect(fitted.profile).toBe(STICKER_LADDER[STICKER_LADDER.length - 1]);
    expect(fitted.seconds).toBeLessThan(20);
    expect(fitted.seconds).toBeGreaterThanOrEqual(2);
    expect(fitted.sticker.length).toBeLessThanOrEqual(1000);
  });

  it('never lengthens a clip shorter than two seconds', async () => {
    const calls: Array<{ profile: StickerProfile; seconds: number }> = [];
    const encoder = makeEncoder(DESCENDING_SIZES, calls);

    await expect(fitAnimatedSticker(encoder, 0.4, 10)).rejects.toThrow('AUDIO_STICKER_TOO_BIG');
    expect(calls.every(call => call.seconds <= 0.4)).toBe(true);
  });

  it('throws AUDIO_STICKER_TOO_BIG when nothing ever fits', async () => {
    const encoder: EncodeSticker = async () => Buffer.alloc(1000);

    await expect(fitAnimatedSticker(encoder, 20, 500)).rejects.toThrow('AUDIO_STICKER_TOO_BIG');
  });

  it('propagates encoder errors', async () => {
    const encoder: EncodeSticker = async () => {
      throw new Error('IMG2WEBP_MISSING');
    };

    await expect(fitAnimatedSticker(encoder, 10, 500)).rejects.toThrow('IMG2WEBP_MISSING');
  });
});

describe('frameDurations', () => {
  it('adds up to exactly three fps over a minute', () => {
    const durations = frameDurations(180, 3, 60_000);

    expect(durations).toHaveLength(180);
    expect(durations.reduce((total, ms) => total + ms, 0)).toBe(60_000);
    expect(durations.every(ms => ms > 0)).toBe(true);
  });

  it('adds up to exactly the total for a sub-second clip', () => {
    const durations = frameDurations(4, 10, 400);

    expect(durations).toEqual([100, 100, 100, 100]);
  });

  it('keeps every delay positive for a tiny clip', () => {
    const durations = frameDurations(4, 10, 400);

    expect(durations.every(ms => ms > 0)).toBe(true);
  });
});

/**
 * animatedStickerFitter.test.ts
 *
 * Unit tests for the quality-ladder search: it must pick the heaviest rung
 * that fits, spend at most five full-length encodes, and only shorten when
 * nothing fits. A fake encoder keeps this suite free of ffmpeg.
 */

import { describe, it, expect } from 'vitest';
import {
  fitAnimatedSticker,
  frameDurations,
  HD_LADDER,
  HD_PLAN,
  LONG_CLIP_LADDER,
  SHORT_CLIP_LADDER,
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
const DESCENDING_SIZES = [
  1600, 1500, 1400, 1300, 1200, 1100, 1000, 900, 800, 700, 600, 500, 400, 300, 200, 100,
];

describe('STICKER_LADDER', () => {
  it('starts smooth and ends at the smallest, strongest-denoised rung', () => {
    expect(STICKER_LADDER).toHaveLength(16);
    expect(STICKER_LADDER[0]).toEqual({ size: 320, fps: 20, quality: 55, denoise: 'light' });
    expect(STICKER_LADDER[15]).toEqual({ size: 128, fps: 8, quality: 0, denoise: 'strong' });
    expect(STICKER_LADDER.slice(0, 4).every(profile => profile.denoise === 'light')).toBe(true);
    expect(STICKER_LADDER.slice(4).every(profile => profile.denoise === 'strong')).toBe(true);
  });
});

describe('fitAnimatedSticker', () => {
  it('picks the heaviest rung that fits when only part of the ladder fits', async () => {
    const encoder = makeEncoder(DESCENDING_SIZES);

    const fitted = await fitAnimatedSticker(encoder, 25, 17_500);

    expect(fitted.profile).toBe(STICKER_LADDER[9]);
    expect(fitted.sticker.length).toBe(17_500);
  });

  it('spends at most five full-length encodes', async () => {
    const calls: Array<{ profile: StickerProfile; seconds: number }> = [];
    const encoder = makeEncoder(DESCENDING_SIZES, calls);

    await fitAnimatedSticker(encoder, 25, 17_500);

    expect(calls.length).toBeLessThanOrEqual(5);
    expect(calls.every(call => call.seconds === 25)).toBe(true);
  });

  it('takes the first rung when the whole ladder fits', async () => {
    const fitted = await fitAnimatedSticker(makeEncoder(DESCENDING_SIZES), 25, 50_000);

    expect(fitted.profile).toBe(STICKER_LADDER[0]);
    expect(fitted.seconds).toBe(25);
  });

  it('shortens the clip when no rung fits at full length', async () => {
    const encoder = makeEncoder(DESCENDING_SIZES);

    const fitted = await fitAnimatedSticker(encoder, 25, 1000);

    expect(fitted.profile).toBe(STICKER_LADDER[STICKER_LADDER.length - 1]);
    expect(fitted.seconds).toBeLessThan(25);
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

describe('long clips', () => {
  it('keeps every long-clip rung at eight fps', () => {
    expect(LONG_CLIP_LADDER.every(profile => profile.fps === 8)).toBe(true);
    expect(LONG_CLIP_LADDER.at(-1)).toEqual(STICKER_LADDER.at(-1));
  });

  it.each([
    [30, STICKER_LADDER],
    [30.1, LONG_CLIP_LADDER],
  ])('picks the ladder for a %s s clip', async (seconds, ladder) => {
    const fitted = await fitAnimatedSticker(async () => Buffer.alloc(1000), seconds, 1000);

    expect(fitted.profile).toBe(ladder[0]);
  });

  it('shortens with the last long-clip rung when nothing fits', async () => {
    const encoder: EncodeSticker = async (_, seconds) => Buffer.alloc(Math.round(seconds * 100));

    const fitted = await fitAnimatedSticker(encoder, 40, 3500);

    expect(fitted.profile).toBe(LONG_CLIP_LADDER.at(-1));
    expect(fitted.seconds).toBeLessThan(40);
  });
});

describe('short clips', () => {
  it('never blurs before the busy-footage fallback', () => {
    expect(SHORT_CLIP_LADDER.slice(0, 10).every(profile => profile.denoise === 'light')).toBe(true);
    expect(SHORT_CLIP_LADDER.at(-1)).toEqual(STICKER_LADDER.at(-1));
  });

  it.each([
    [20, SHORT_CLIP_LADDER],
    [20.1, STICKER_LADDER],
  ])('picks the ladder for a %s s clip', async (seconds, ladder) => {
    const fitted = await fitAnimatedSticker(async () => Buffer.alloc(1000), seconds, 1000);

    expect(fitted.profile).toBe(ladder[0]);
  });

  it('chases the spare bytes with bigger quality steps', async () => {
    const encoder: EncodeSticker = async profile => Buffer.alloc(profile.quality * 10);

    const fitted = await fitAnimatedSticker(encoder, 10, 940);

    expect(fitted.quality).toBe(93);
    expect(fitted.sticker.length).toBe(930);
  });

  it('stops raising quality at the ceiling', async () => {
    const seen: number[] = [];
    const encoder: EncodeSticker = async profile => {
      seen.push(profile.quality);
      return Buffer.alloc(profile.quality);
    };

    const fitted = await fitAnimatedSticker(encoder, 10, 10_000);

    expect(fitted.quality).toBe(95);
    expect(Math.max(...seen)).toBe(95);
  });
});

describe('fitAnimatedSticker quality fill', () => {
  /** Rung 0 never fits; every other rung weighs `perStep` more per quality point. */
  function qualityEncoder(base: number, perStep: number, seen: StickerProfile[]): EncodeSticker {
    return async profile => {
      seen.push(profile);
      const rung = STICKER_LADDER[1] as StickerProfile;
      if (profile.quality === STICKER_LADDER[0]?.quality) return Buffer.alloc(10_000);
      return Buffer.alloc(base + Math.max(0, profile.quality - rung.quality) * perStep);
    };
  }

  it('raises quality without touching size, fps or denoise', async () => {
    const seen: StickerProfile[] = [];

    const fitted = await fitAnimatedSticker(qualityEncoder(800, 20, seen), 25, 1000);

    const rung = STICKER_LADDER[1] as StickerProfile;
    expect(fitted.profile).toBe(rung);
    expect(fitted.quality).toBe(rung.quality + 8);
    expect(fitted.sticker.length).toBe(960);
    expect(seen.at(-1)).toMatchObject({ size: rung.size, fps: rung.fps, denoise: rung.denoise });
  });

  it('keeps the rung result when every higher quality is too big', async () => {
    const fitted = await fitAnimatedSticker(qualityEncoder(800, 500, []), 25, 1000);

    expect(fitted.quality).toBe(STICKER_LADDER[1]?.quality);
    expect(fitted.sticker.length).toBe(800);
  });

  it('also fills the spare bytes of a long clip', async () => {
    const encoder: EncodeSticker = async profile => Buffer.alloc(profile.quality * 10);

    const fitted = await fitAnimatedSticker(encoder, 40, 400);

    const top = LONG_CLIP_LADDER[0] as StickerProfile;
    expect(fitted.profile).toBe(top);
    expect(fitted.quality).toBe(top.quality + 8);
  });

  it('skips the fill when the budget is already used', async () => {
    const seen: StickerProfile[] = [];

    const fitted = await fitAnimatedSticker(qualityEncoder(960, 20, seen), 25, 1000);

    expect(fitted.quality).toBe(STICKER_LADDER[1]?.quality);
    expect(seen.every(profile => STICKER_LADDER.includes(profile))).toBe(true);
  });
});

describe('HD plan', () => {
  it('never blurs before the busy-footage fallback and ends on the lightest rung', () => {
    expect(HD_LADDER.slice(0, 16).every(profile => profile.denoise === 'light')).toBe(true);
    expect(HD_LADDER.at(-1)).toEqual(STICKER_LADDER.at(-1));
  });

  it('holds at least 15 fps until the busy-footage fallback', () => {
    expect(HD_LADDER.slice(0, 12).every(profile => profile.fps >= 15)).toBe(true);
  });

  it('searches the HD ladder when asked to', async () => {
    const encoder: EncodeSticker = async () => Buffer.alloc(1000);

    const fitted = await fitAnimatedSticker(encoder, 10, 1000, HD_PLAN);

    expect(fitted.profile).toBe(HD_LADDER[0]);
  });

  it('chases the spare bytes up to the quality ceiling', async () => {
    const encoder: EncodeSticker = async profile => Buffer.alloc(profile.quality);

    const fitted = await fitAnimatedSticker(encoder, 10, 10_000, HD_PLAN);

    expect(fitted.quality).toBe(95);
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

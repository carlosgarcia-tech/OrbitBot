/**
 * StickerService.concurrent.test.ts
 *
 * Parallel stickers must not share temp files. Before the fix, two conversions
 * starting in the same millisecond used `Date.now()` in their filenames, so one
 * overwrote the other's source and cleanup deleted files still in use.
 *
 * The test freezes `Date.now()` and converts several solid images at once: each
 * sticker must keep its own colour.
 */

import { describe, it, expect, vi } from 'vitest';
import { StickerService } from '@/services/media/StickerService.js';
import { centrePixel, solidPng } from '../../helpers/image.js';

const COLORS = [
  { r: 200, g: 20, b: 20 },
  { r: 20, g: 200, b: 20 },
  { r: 20, g: 20, b: 200 },
  { r: 200, g: 200, b: 20 },
  { r: 200, g: 20, b: 200 },
  { r: 20, g: 200, b: 200 },
];

describe('StickerService concurrency', () => {
  it('keeps concurrent conversions independent when time is frozen', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    const service = new StickerService();

    try {
      const sources = COLORS.map(color => solidPng(64, 64, color));
      const stickers = await Promise.all(sources.map(source => service.imageToSticker(source)));

      for (const [index, sticker] of stickers.entries()) {
        const expected = COLORS[index];
        const actual = await centrePixel(sticker);
        expect(Math.abs(actual.r - expected.r)).toBeLessThanOrEqual(12);
        expect(Math.abs(actual.g - expected.g)).toBeLessThanOrEqual(12);
        expect(Math.abs(actual.b - expected.b)).toBeLessThanOrEqual(12);
      }
    } finally {
      clock.mockRestore();
    }
  }, 60_000);
});

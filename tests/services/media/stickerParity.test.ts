/**
 * stickerParity.test.ts
 *
 * The harness has to prove three things before Rust exists: identical output
 * passes, different pixels fail the SSIM threshold, and audio compares by
 * duration/hash instead of pretending to have frames.
 *
 * @author **Carlos G**
 */

import { readFileSync } from 'fs';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_STICKER_FIXTURES_DIR,
  resolveStickerFixturePath,
} from '../../../src/services/media/stickerFixtures.js';
import {
  compareStickerBuffers,
  probeDurationMs,
  probeWebp,
  sha256,
  sizeRatio,
} from '../../../src/services/media/stickerParity.js';
import { StickerService } from '../../../src/services/media/StickerService.js';

let staticSticker: Buffer;
let oddSticker: Buffer;

beforeAll(async () => {
  const service = new StickerService();
  const staticPng = readFileSync(
    resolveStickerFixturePath(DEFAULT_STICKER_FIXTURES_DIR, 'static.png'),
  );
  const oddPng = readFileSync(resolveStickerFixturePath(DEFAULT_STICKER_FIXTURES_DIR, 'odd.png'));
  [staticSticker, oddSticker] = await Promise.all([
    service.imageToSticker(staticPng),
    service.imageToSticker(oddPng),
  ]);
});

describe('sizeRatio', () => {
  it('is zero for equal sizes and grows with the difference', () => {
    expect(sizeRatio(100, 100)).toBe(0);
    expect(sizeRatio(90, 100)).toBeCloseTo(0.1, 5);
    expect(sizeRatio(0, 0)).toBe(0);
  });
});

describe('probeWebp', () => {
  it('reads size and animation metadata from an encoded sticker', async () => {
    const probe = await probeWebp(staticSticker);

    expect(probe).toMatchObject({ width: 512, height: 512, animated: false });
    expect(probe!.frames).toBe(0);
    expect(probe!.hasAlpha).toBe(false);
  });

  it('returns null for a non-WebP buffer', async () => {
    await expect(probeWebp(Buffer.from('not a webp'))).resolves.toBeNull();
  });
});

describe('compareStickerBuffers', () => {
  it('passes identical outputs with byte equality and SSIM 1', async () => {
    const comparison = await compareStickerBuffers(staticSticker, staticSticker, 'static');

    expect(comparison.ok).toBe(true);
    expect(comparison.hashEqual).toBe(true);
    expect(comparison.ssim).toBe(1);
    expect(comparison.a.sha256).toBe(sha256(staticSticker));
  });

  it('fails different pixels against a strict SSIM threshold', async () => {
    const comparison = await compareStickerBuffers(staticSticker, oddSticker, 'odd', {
      minSsim: 0.9999,
      maxSizeRatio: 10,
    });

    expect(comparison.hashEqual).toBe(false);
    expect(comparison.ssim).not.toBeNull();
    expect(comparison.ssim!).toBeLessThan(0.9999);
    expect(comparison.ok).toBe(false);
    expect(comparison.reasons.some(reason => reason.startsWith('ssim'))).toBe(true);
  });

  it('compares audio by duration and hash without SSIM', async () => {
    const audioPath = resolveStickerFixturePath(DEFAULT_STICKER_FIXTURES_DIR, 'audio.ogg');
    const audio = readFileSync(audioPath);

    const comparison = await compareStickerBuffers(
      audio,
      audio,
      'audio',
      {},
      {
        a: audioPath,
        b: audioPath,
      },
    );

    expect(comparison.ok).toBe(true);
    expect(comparison.hashEqual).toBe(true);
    expect(comparison.ssim).toBeNull();
    expect(comparison.a.durationMs).toBeGreaterThan(500);
    expect(probeDurationMs(audioPath)).toBeGreaterThan(500);
  });
});

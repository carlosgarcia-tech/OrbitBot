/**
 * stickerEncoder.test.ts
 *
 * The ladder must keep the TypeScript output whenever the Rust encoder fails,
 * and the shadow collector must never affect the sticker being sent.
 *
 * @author **Carlos G**
 */

import { describe, expect, it, vi } from 'vitest';
import {
  encodeWithFallback,
  type AnimationEncodeRequest,
  type AnimationEncoder,
  type EncoderFallback,
} from '../../../src/services/media/stickerEncoder.js';
import {
  stickerSidecar,
  StickerSidecarError,
} from '../../../src/services/media/stickerSidecarClient.js';
import {
  maybeShadowEncode,
  StickerShadowCollector,
} from '../../../src/services/media/stickerShadow.js';

const request: AnimationEncodeRequest = {
  dir: '/tmp/frames',
  frames: [{ name: '00001.png', delayMs: 100 }],
  quality: 75,
  loop: 0,
  width: 320,
  height: 320,
};

function encoder(id: 'rust' | 'ts', result: Buffer | Error): AnimationEncoder {
  return {
    id,
    async encode() {
      if (result instanceof Error) throw result;
      return result;
    },
  };
}

describe('encodeWithFallback', () => {
  it('uses the Rust encoder when it succeeds', async () => {
    const result = await encodeWithFallback(
      encoder('rust', Buffer.from('rust')),
      encoder('ts', Buffer.from('ts')),
      request,
    );

    expect(result.engine).toBe('rust');
    expect(result.buffer.toString()).toBe('rust');
    expect(result.fallbackCode).toBeUndefined();
  });

  it('falls back to TypeScript and reports the wire code', async () => {
    const onFallback = vi.fn<(failure: EncoderFallback) => void>();

    const result = await encodeWithFallback(
      encoder('rust', new StickerSidecarError('E_ENCODE', 'boom', false)),
      encoder('ts', Buffer.from('ts')),
      request,
      { onFallback },
    );

    expect(result.engine).toBe('ts');
    expect(result.buffer.toString()).toBe('ts');
    expect(result.fallbackCode).toBe('E_ENCODE');
    expect(onFallback).toHaveBeenCalledWith({ code: 'E_ENCODE', message: 'boom', fatal: false });
  });

  it('keeps TypeScript as the only engine when Rust is not selected', async () => {
    const result = await encodeWithFallback(null, encoder('ts', Buffer.from('ts')), request);

    expect(result.engine).toBe('ts');
    expect(result.fallbackCode).toBeUndefined();
  });
});

describe('StickerShadowCollector', () => {
  it('aggregates size ratios, SSIM and hash equality', () => {
    const collector = new StickerShadowCollector();
    collector.record({
      ok: true,
      sizeRatio: 1.1,
      hashEqual: true,
      ssim: 0.999,
      tsBytes: 1_000,
      rustBytes: 1_100,
      rustDurationMs: 12,
      at: 1,
    });
    collector.record({
      ok: true,
      sizeRatio: 1.3,
      hashEqual: false,
      ssim: 0.995,
      tsBytes: 1_000,
      rustBytes: 1_300,
      rustDurationMs: 15,
      at: 2,
    });
    collector.record({
      ok: false,
      sizeRatio: 1,
      hashEqual: false,
      ssim: null,
      tsBytes: 1_000,
      rustBytes: 0,
      rustDurationMs: 1,
      error: 'E_CRASH',
      at: 3,
    });

    const snapshot = collector.snapshot();

    expect(snapshot.samples).toBe(3);
    expect(snapshot.failures).toBe(1);
    expect(snapshot.sizeRatio.max).toBe(1.3);
    expect(snapshot.ssim).toEqual({ p50: 0.995, p95: 0.999 });
    expect(snapshot.hashEqualRate).toBeCloseTo(1 / 3, 5);
  });

  it('returns an empty snapshot before the first sample', () => {
    expect(new StickerShadowCollector().snapshot()).toEqual({
      samples: 0,
      failures: 0,
      sizeRatio: { p50: 0, p95: 0, max: 0 },
      ssim: null,
      hashEqualRate: 0,
    });
  });
});

describe('maybeShadowEncode', () => {
  it('does nothing when shadow mode is off', () => {
    const encode = vi.spyOn(stickerSidecar, 'encode');

    maybeShadowEncode(request, Buffer.from('ts'), false);

    expect(encode).not.toHaveBeenCalled();
    encode.mockRestore();
  });
});

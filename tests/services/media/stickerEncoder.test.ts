/**
 * stickerEncoder.test.ts
 *
 * The ladder must keep the TypeScript output whenever the Rust encoder fails,
 * and the shadow collector must never affect the sticker being sent.
 *
 * @author **Carlos G**
 */

import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, relative } from 'path';
import { describe, expect, it, vi } from 'vitest';
import {
  encodeWithFallback,
  img2webpStickerEncoder,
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

describe('Img2WebpEncoder', () => {
  it('resolves the output next to the frames when the directory is relative', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sticker-encoder-'));
    const frames = join(root, 'frames');
    const bin = join(root, 'bin');
    mkdirSync(frames);
    mkdirSync(bin);
    writeFileSync(join(frames, '00001.png'), 'png');
    // Fake img2webp: writes the payload to the `-o` path and fails on any
    // relative output, which is exactly what the real binary does.
    writeFileSync(
      join(bin, 'img2webp'),
      '#!/bin/sh\nwhile [ $# -gt 0 ]; do\n  if [ "$1" = "-o" ]; then shift; printf "RIFFfakeWEBP" > "$1"; exit 0; fi\n  shift\ndone\nexit 1\n',
    );
    chmodSync(join(bin, 'img2webp'), 0o755);

    const originalPath = process.env.PATH;
    process.env.PATH = bin;
    try {
      const output = await img2webpStickerEncoder.encode({
        ...request,
        dir: relative(process.cwd(), frames),
        frames: [{ name: '00001.png', delayMs: 100 }],
      });

      expect(output.toString()).toBe('RIFFfakeWEBP');
    } finally {
      process.env.PATH = originalPath;
      rmSync(root, { recursive: true, force: true });
    }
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

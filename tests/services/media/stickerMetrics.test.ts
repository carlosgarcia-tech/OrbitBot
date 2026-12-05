/**
 * stickerMetrics.test.ts
 *
 * Unit tests for the sticker pipeline collector: percentile definition,
 * success/failure recording, aggregation and the bounded window.
 *
 * Timing values are asserted only for sane ranges; deterministic aggregation
 * goes through `record()` with fixed samples.
 *
 * @author **Carlos G**
 */

import { describe, expect, it } from 'vitest';
import {
  errorCodeOf,
  percentile,
  StickerMetricsCollector,
  type StickerEngineId,
  type StickerSample,
} from '../../../src/services/media/stickerMetrics.js';

function sample(overrides: Partial<StickerSample> = {}): StickerSample {
  return {
    engine: 'ts',
    kind: 'image',
    durationMs: 100,
    cpuSeconds: 0.1,
    rssPeakBytes: 100_000_000,
    inputBytes: 1_000,
    outputBytes: 20_000,
    ok: true,
    at: 1,
    ...overrides,
  };
}

describe('percentile', () => {
  it('uses nearest-rank so small windows stay explainable', () => {
    const values = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];

    expect(percentile(values, 50)).toBe(50);
    expect(percentile(values, 95)).toBe(100);
    expect(percentile(values, 99)).toBe(100);
    expect(percentile(values, 0)).toBe(10);
  });

  it('returns zero for an empty window', () => {
    expect(percentile([], 95)).toBe(0);
  });
});

describe('errorCodeOf', () => {
  it('prefers a system error code over the message', () => {
    const error = Object.assign(new Error('spawn ffmpeg ENOENT'), { code: 'ENOENT' });
    expect(errorCodeOf(error)).toBe('ENOENT');
  });

  it('falls back to the message and then to the value', () => {
    expect(errorCodeOf(new Error('IMG2WEBP_MISSING'))).toBe('IMG2WEBP_MISSING');
    expect(errorCodeOf('boom')).toBe('boom');
  });
});

describe('StickerMetricsCollector', () => {
  it('records a successful measurement with CPU, RSS and output size', async () => {
    const collector = new StickerMetricsCollector();

    const result = await collector.measure('image', 1_234, async () => Buffer.alloc(4_096));

    expect(result).toHaveLength(4_096);
    const [recorded] = collector.getSamples();
    expect(recorded).toMatchObject({
      engine: 'ts',
      kind: 'image',
      inputBytes: 1_234,
      outputBytes: 4_096,
      ok: true,
    });
    expect(recorded!.durationMs).toBeGreaterThanOrEqual(0);
    expect(recorded!.cpuSeconds).toBeGreaterThanOrEqual(0);
    expect(recorded!.rssPeakBytes).toBeGreaterThan(0);
  });

  it('measures composite results through the outputBytes callback', async () => {
    const collector = new StickerMetricsCollector();

    await collector.measure(
      'audio',
      10,
      async () => ({ sticker: Buffer.alloc(100), audio: Buffer.alloc(50) }),
      { outputBytes: parts => parts.sticker.length + parts.audio.length },
    );

    expect(collector.getSamples()[0]).toMatchObject({ kind: 'audio', outputBytes: 150 });
  });

  it('records failures and rethrows the original error', async () => {
    const collector = new StickerMetricsCollector();
    const failure = Object.assign(new Error('spawn ffmpeg ENOENT'), { code: 'ENOENT' });

    await expect(
      collector.measure('video', 50, async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);

    expect(collector.getSamples()[0]).toMatchObject({
      ok: false,
      errorCode: 'ENOENT',
      outputBytes: 0,
    });
  });

  it('aggregates latency, failures, sizes and engine/kind groups', () => {
    const collector = new StickerMetricsCollector();
    collector.record(sample({ durationMs: 100, kind: 'image', outputBytes: 10_000 }));
    collector.record(sample({ durationMs: 200, kind: 'image', outputBytes: 60_000 }));
    collector.record(sample({ durationMs: 900, kind: 'video', outputBytes: 700_000 }));
    collector.record(
      sample({ durationMs: 1_000, kind: 'video', ok: false, outputBytes: 0, errorCode: 'E' }),
    );
    collector.record(
      sample({ durationMs: 300, kind: 'audio', engine: 'rust', outputBytes: 300_000 }),
    );

    const snapshot = collector.snapshot();

    expect(snapshot.sampleCount).toBe(5);
    expect(snapshot.durationMs).toMatchObject({ p50: 300, p95: 1_000, max: 1_000 });
    expect(snapshot.failure).toEqual({ count: 1, rate: 0.2 });
    expect(snapshot.byKind.image).toMatchObject({ count: 2, p50: 100 });
    expect(snapshot.byKind.video).toMatchObject({ count: 2, failures: 1 });
    expect(snapshot.byEngine.rust).toMatchObject({ count: 1, p50: 300 });
    expect(snapshot.outputBytes.max).toBe(700_000);
    expect(snapshot.outputBytes.buckets).toMatchObject({
      '<50KB': 1,
      '<100KB': 1,
      '<250KB': 0,
      '<500KB': 1,
      '<1000KB': 1,
      '>=1MB': 0,
    });
    expect(snapshot.cpuSeconds.total).toBeCloseTo(0.5, 5);
  });

  it('keeps only the configured window', () => {
    const collector = new StickerMetricsCollector(2);
    collector.record(sample({ durationMs: 1 }));
    collector.record(sample({ durationMs: 2 }));
    collector.record(sample({ durationMs: 3 }));

    expect(collector.getSamples().map(s => s.durationMs)).toEqual([2, 3]);
    expect(collector.snapshot().sampleCount).toBe(2);
  });

  it('resets the window', () => {
    const collector = new StickerMetricsCollector();
    collector.record(sample());

    collector.reset();

    expect(collector.getSamples()).toEqual([]);
    expect(collector.snapshot().sampleCount).toBe(0);
  });

  it('counts Rust fallbacks per reason against every attempt', () => {
    const collector = new StickerMetricsCollector();
    collector.record(sample());
    collector.record(sample());
    collector.recordFallback('E_CRASH');
    collector.recordFallback('E_CRASH');
    collector.recordFallback('E_ENCODE');

    expect(collector.snapshot().fallback).toEqual({
      count: 3,
      rate: 0.6,
      byReason: { E_CRASH: 2, E_ENCODE: 1 },
    });
  });

  it('clears fallbacks on reset', () => {
    const collector = new StickerMetricsCollector();
    collector.recordFallback('E_CRASH');

    collector.reset();

    expect(collector.snapshot().fallback).toEqual({ count: 0, rate: 0, byReason: {} });
  });

  it('resolves the engine after the operation finishes', async () => {
    const collector = new StickerMetricsCollector();
    let engine: StickerEngineId = 'ts';

    await collector.measure(
      'audio',
      1,
      async () => {
        engine = 'rust';
        return Buffer.alloc(1);
      },
      { engine: () => engine },
    );

    expect(collector.getSamples()[0]?.engine).toBe('rust');
  });
});

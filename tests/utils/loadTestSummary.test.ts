/**
 * loadTestSummary.test.ts
 *
 * Percentiles and the failure rate must be exact: the load-test script exits
 * non-zero from these numbers, so an off-by-one would hide real errors.
 *
 * @author **Carlos G**
 */

import { describe, expect, it } from 'vitest';
import { percentile, summarizeLoadTest, type LoadSample } from '../../src/utils/loadTestSummary.js';

describe('percentile', () => {
  it('returns 0 for an empty list', () => {
    expect(percentile([], 95)).toBe(0);
  });

  it('uses nearest-rank and does not mutate the input', () => {
    const values = [40, 10, 30, 20];
    expect(percentile(values, 50)).toBe(20);
    expect(percentile(values, 95)).toBe(40);
    expect(values).toEqual([40, 10, 30, 20]);
  });

  it('clamps the percentile to 0-100', () => {
    expect(percentile([1, 2, 3], -5)).toBe(1);
    expect(percentile([1, 2, 3], 150)).toBe(3);
  });
});

describe('summarizeLoadTest', () => {
  const samples: LoadSample[] = [
    { durationMs: 10, ok: true },
    { durationMs: 20, ok: true },
    { durationMs: 30, ok: false },
    { durationMs: 40, ok: true },
  ];

  it('counts successes, failures and the error rate', () => {
    const summary = summarizeLoadTest(samples, 1_000);

    expect(summary.total).toBe(4);
    expect(summary.ok).toBe(3);
    expect(summary.failed).toBe(1);
    expect(summary.errorRate).toBe(0.25);
    expect(summary.requestsPerSecond).toBe(4);
  });

  it('computes latency percentiles and the maximum', () => {
    const summary = summarizeLoadTest(samples, 1_000);

    expect(summary.p50).toBe(20);
    expect(summary.p95).toBe(40);
    expect(summary.p99).toBe(40);
    expect(summary.max).toBe(40);
  });

  it('avoids dividing by zero on an instant run', () => {
    expect(summarizeLoadTest([], 0)).toMatchObject({
      total: 0,
      errorRate: 0,
      p50: 0,
      p95: 0,
      max: 0,
    });
  });
});

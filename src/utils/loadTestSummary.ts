/**
 * loadTestSummary.ts
 *
 * Pure aggregation for the panel load test script. Keeping the maths here lets
 * the percentiles be tested without opening sockets.
 *
 * @author **Carlos G**
 */

/** One completed request. */
export interface LoadSample {
  /** Wall-clock duration in milliseconds. */
  durationMs: number;
  /** True for a 2xx response that completed without a network error. */
  ok: boolean;
}

/** Aggregated result printed by the load test. */
export interface LoadSummary {
  total: number;
  ok: number;
  failed: number;
  /** Failed / total, in the 0-1 range. */
  errorRate: number;
  /** Completed requests per second of wall time. */
  requestsPerSecond: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

/**
 * Nearest-rank percentile over an unsorted sample list.
 *
 * @param values Durations in milliseconds; the input is not mutated.
 * @param p Percentile in [0, 100].
 * @returns The selected duration, or 0 for an empty list.
 */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((Math.min(100, Math.max(0, p)) / 100) * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))] ?? 0;
}

/**
 * Summarises the samples of one load-test run.
 *
 * @param samples Completed requests in completion order.
 * @param elapsedMs Wall time of the whole run; zero is treated as one to avoid
 *   dividing by zero and reporting `Infinity`.
 */
export function summarizeLoadTest(samples: readonly LoadSample[], elapsedMs: number): LoadSummary {
  const durations = samples.map(sample => sample.durationMs);
  const ok = samples.filter(sample => sample.ok).length;
  const total = samples.length;
  return {
    total,
    ok,
    failed: total - ok,
    errorRate: total === 0 ? 0 : (total - ok) / total,
    requestsPerSecond: total / (Math.max(elapsedMs, 1) / 1000),
    p50: percentile(durations, 50),
    p95: percentile(durations, 95),
    p99: percentile(durations, 99),
    max: durations.length === 0 ? 0 : Math.max(...durations),
  };
}

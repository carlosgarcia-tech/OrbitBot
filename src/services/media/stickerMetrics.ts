/**
 * stickerMetrics.ts
 *
 * Lightweight instrumentation for the sticker pipeline.
 *
 * The roadmap needs a numeric baseline before a Rust encoder can be compared
 * against TypeScript: p50/p95 latency, CPU seconds per sticker, peak RSS,
 * failure rate and the output-size distribution. Sampling happens at the
 * public `StickerService` entry points, so nested helper calls are not counted
 * twice.
 *
 * Samples are kept in a bounded in-memory window. There is no persistence and
 * no timer: the benchmark CLI and the panel read the same snapshot, and
 * `reset()` starts a clean window for a reproducible run.
 *
 * @author **Carlos G**
 * @created 2026-12-04
 */

/** Sticker pipeline path that produced a sample. */
export type StickerKind = 'image' | 'video' | 'audio';

/** Encoding backend that produced a sample. */
export type StickerEngineId = 'ts' | 'rust';

/** One completed (or failed) sticker operation. */
export interface StickerSample {
  engine: StickerEngineId;
  kind: StickerKind;
  /** Wall-clock duration of the operation. */
  durationMs: number;
  /** Process CPU time consumed by the operation, in seconds. */
  cpuSeconds: number;
  /** Highest resident set size observed while the operation ran. */
  rssPeakBytes: number;
  inputBytes: number;
  outputBytes: number;
  ok: boolean;
  /** Error code or message when `ok` is false. */
  errorCode?: string;
  /** Epoch milliseconds when the sample finished. */
  at: number;
}

/** Size buckets used by the baseline report. */
export const OUTPUT_SIZE_BUCKETS = [50_000, 100_000, 250_000, 500_000, 1_000_000] as const;

/** Aggregated view returned by `snapshot()`. */
export interface StickerMetricsSnapshot {
  sampleCount: number;
  windowSize: number;
  durationMs: { p50: number; p95: number; p99: number; max: number };
  cpuSeconds: { p50: number; p95: number; total: number };
  rssPeakBytes: { p95: number; max: number };
  failure: { count: number; rate: number };
  /**
   * Rust-to-TS fallbacks per rung. `rate` is `count / (sampleCount + count)`:
   * a fallback adds one hidden TS encode, so this is the share of attempts
   * that did not use the requested engine.
   */
  fallback: { count: number; rate: number; byReason: Record<string, number> };
  outputBytes: {
    p50: number;
    p95: number;
    max: number;
    total: number;
    buckets: Record<string, number>;
  };
  byKind: Record<StickerKind, { count: number; p50: number; p95: number; failures: number }>;
  byEngine: Record<StickerEngineId, { count: number; p50: number; p95: number; failures: number }>;
}

/** Options for a single measured operation. */
export interface MeasureOptions<T> {
  /** Fixed engine, or a resolver evaluated when the operation finishes. */
  engine?: StickerEngineId | (() => StickerEngineId);
  /** Extracts the output size when the result is not a Buffer. */
  outputBytes?: (result: T) => number;
}

const DEFAULT_WINDOW_SIZE = 1_000;
const RSS_SAMPLE_INTERVAL_MS = 25;

/**
 * Nearest-rank percentile: the smallest value that is at least `p` percent of
 * the window. This is the definition the baseline report documents.
 */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(Math.max(rank, 1), sorted.length) - 1] ?? 0;
}

/** Stable error code for grouping failures in the report. */
export function errorCodeOf(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (typeof code === 'string' && code.length > 0) return code;
    return error.message.slice(0, 120) || error.name;
  }
  return String(error).slice(0, 120);
}

/** Buffer size, or the `outputBytes` callback for composite results. */
function resultBytes<T>(result: T, outputBytes?: (result: T) => number): number {
  if (outputBytes) return outputBytes(result);
  return Buffer.isBuffer(result) ? result.length : 0;
}

/** Resolves the recorded engine, which may depend on the finished operation. */
function resolveEngine(engine: MeasureOptions<unknown>['engine']): StickerEngineId {
  if (typeof engine === 'function') return engine();
  return engine ?? 'ts';
}

/** Samples RSS while the operation runs and returns the observed peak. */
function startRssSampler(): { stop: () => number } {
  let peak = process.memoryUsage().rss;
  const timer = setInterval(() => {
    peak = Math.max(peak, process.memoryUsage().rss);
  }, RSS_SAMPLE_INTERVAL_MS);
  timer.unref();

  return {
    stop: () => {
      clearInterval(timer);
      return Math.max(peak, process.memoryUsage().rss);
    },
  };
}

/**
 * Bounded collector for sticker samples.
 *
 * `measure` never swallows errors: it records the failure and rethrows, so the
 * caller keeps its original error semantics.
 */
export class StickerMetricsCollector {
  private samples: StickerSample[] = [];
  private fallbacks = new Map<string, number>();
  private readonly startedAt = Date.now();

  constructor(private readonly windowSize: number = DEFAULT_WINDOW_SIZE) {}

  /** Runs `operation` and records one sample, whether it succeeds or fails. */
  async measure<T>(
    kind: StickerKind,
    inputBytes: number,
    operation: () => Promise<T>,
    options: MeasureOptions<T> = {},
  ): Promise<T> {
    const startedAt = performance.now();
    const cpuStart = process.cpuUsage();
    const rss = startRssSampler();

    try {
      const result = await operation();
      this.push({
        engine: resolveEngine(options.engine),
        kind,
        durationMs: performance.now() - startedAt,
        cpuSeconds: this.cpuDelta(cpuStart),
        rssPeakBytes: rss.stop(),
        inputBytes,
        outputBytes: resultBytes(result, options.outputBytes),
        ok: true,
        at: Date.now(),
      });
      return result;
    } catch (error) {
      this.push({
        engine: resolveEngine(options.engine),
        kind,
        durationMs: performance.now() - startedAt,
        cpuSeconds: this.cpuDelta(cpuStart),
        rssPeakBytes: rss.stop(),
        inputBytes,
        outputBytes: 0,
        ok: false,
        errorCode: errorCodeOf(error),
        at: Date.now(),
      });
      throw error;
    }
  }

  /** Directly records a sample; exposed for imports and tests. */
  record(sample: StickerSample): void {
    this.push(sample);
  }

  /** Records a Rust-to-TS fallback for the current window. */
  recordFallback(reason: string): void {
    this.fallbacks.set(reason, (this.fallbacks.get(reason) ?? 0) + 1);
  }

  /** Empties the window without touching the process. */
  reset(): void {
    this.samples = [];
    this.fallbacks.clear();
  }

  /** Current samples, oldest first. */
  getSamples(): readonly StickerSample[] {
    return this.samples;
  }

  /** Aggregated metrics for the current window. */
  snapshot(): StickerMetricsSnapshot {
    const samples = this.samples;
    const durations = samples.map(s => s.durationMs);
    const cpu = samples.map(s => s.cpuSeconds);
    const rss = samples.map(s => s.rssPeakBytes);
    const outputs = samples.filter(s => s.ok).map(s => s.outputBytes);
    const failures = samples.filter(s => !s.ok).length;

    return {
      sampleCount: samples.length,
      windowSize: this.windowSize,
      durationMs: {
        p50: percentile(durations, 50),
        p95: percentile(durations, 95),
        p99: percentile(durations, 99),
        max: durations.length > 0 ? Math.max(...durations) : 0,
      },
      cpuSeconds: {
        p50: percentile(cpu, 50),
        p95: percentile(cpu, 95),
        total: cpu.reduce((sum, value) => sum + value, 0),
      },
      rssPeakBytes: {
        p95: percentile(rss, 95),
        max: rss.length > 0 ? Math.max(...rss) : 0,
      },
      failure: {
        count: failures,
        rate: samples.length > 0 ? failures / samples.length : 0,
      },
      fallback: this.fallbackSnapshot(),
      outputBytes: {
        p50: percentile(outputs, 50),
        p95: percentile(outputs, 95),
        max: outputs.length > 0 ? Math.max(...outputs) : 0,
        total: outputs.reduce((sum, value) => sum + value, 0),
        buckets: this.sizeBuckets(outputs),
      },
      byKind: {
        image: this.group(samples, s => s.kind === 'image'),
        video: this.group(samples, s => s.kind === 'video'),
        audio: this.group(samples, s => s.kind === 'audio'),
      },
      byEngine: {
        ts: this.group(samples, s => s.engine === 'ts'),
        rust: this.group(samples, s => s.engine === 'rust'),
      },
    };
  }

  /** Uptime of the collector window, in milliseconds. */
  uptimeMs(): number {
    return Date.now() - this.startedAt;
  }

  private fallbackSnapshot(): {
    count: number;
    rate: number;
    byReason: Record<string, number>;
  } {
    const byReason: Record<string, number> = {};
    let count = 0;
    for (const [reason, value] of this.fallbacks) {
      byReason[reason] = value;
      count += value;
    }
    const attempts = this.samples.length + count;
    return { count, rate: attempts > 0 ? count / attempts : 0, byReason };
  }

  private cpuDelta(start: NodeJS.CpuUsage): number {
    const used = process.cpuUsage(start);
    return (used.user + used.system) / 1_000_000;
  }

  private group(
    samples: readonly StickerSample[],
    predicate: (sample: StickerSample) => boolean,
  ): { count: number; p50: number; p95: number; failures: number } {
    const group = samples.filter(predicate);
    const durations = group.map(s => s.durationMs);
    return {
      count: group.length,
      p50: percentile(durations, 50),
      p95: percentile(durations, 95),
      failures: group.filter(s => !s.ok).length,
    };
  }

  private sizeBuckets(outputs: readonly number[]): Record<string, number> {
    const buckets: Record<string, number> = {};
    for (const size of OUTPUT_SIZE_BUCKETS) {
      buckets[`<${Math.round(size / 1_000)}KB`] = 0;
    }
    buckets['>=1MB'] = 0;

    for (const size of outputs) {
      const bucket = OUTPUT_SIZE_BUCKETS.find(limit => size < limit);
      if (bucket === undefined) buckets['>=1MB']++;
      else buckets[`<${Math.round(bucket / 1_000)}KB`]++;
    }
    return buckets;
  }

  private push(sample: StickerSample): void {
    this.samples.push(sample);
    if (this.samples.length > this.windowSize) {
      this.samples.shift();
    }
  }
}

/** Process-wide collector shared by the service, the panel and the CLI. */
export const stickerMetrics = new StickerMetricsCollector();

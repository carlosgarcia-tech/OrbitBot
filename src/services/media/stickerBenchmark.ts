/**
 * stickerBenchmark.ts
 *
 * Reproducible baseline for the sticker pipeline.
 *
 * It runs the committed golden fixtures through the TypeScript encoder and
 * reports p50/p95 latency, CPU seconds, peak RSS, failure rate and output size.
 * The same result shape feeds `docs/STICKER_BASELINE.md`, so the Rust sidecar
 * can be compared against a number instead of an impression.
 *
 * @author **Carlos G**
 * @created 2026-12-04
 */

import { spawnSync } from 'child_process';
import { readFileSync } from 'fs';
import os from 'os';
import { StickerService } from './StickerService.js';
import {
  DEFAULT_STICKER_FIXTURES_DIR,
  loadStickerFixtures,
  resolveStickerFixturePath,
  type StickerFixture,
} from './stickerFixtures.js';
import {
  getStickerEngineStatus,
  initializeStickerEngine,
  type StickerEngineStatus,
} from './stickerEngine.js';
import { stickerSidecar } from './stickerSidecarClient.js';
import {
  percentile,
  StickerMetricsCollector,
  stickerMetrics,
  type StickerMetricsSnapshot,
  type StickerSample,
} from './stickerMetrics.js';
import { probeWebp } from './stickerParity.js';

/** Environment metadata that makes a baseline comparable. */
export interface BenchmarkEnvironment {
  node: string;
  platform: string;
  arch: string;
  cpus: number;
  totalMemoryBytes: number;
  ffmpeg: string;
  img2webp: string;
  gitSha: string;
}

/** Metrics for one fixture across the measured iterations. */
export interface StickerFixtureBenchmark {
  id: string;
  kind: StickerFixture['kind'];
  ok: boolean;
  /** True when the host lacks a required binary, so the case did not run. */
  skipped?: boolean;
  skipReason?: string;
  samples: number;
  durationMs: { p50: number; p95: number; max: number };
  cpuSeconds: { p50: number; total: number };
  outputBytes: { p50: number; max: number };
  failures: number;
  problems: string[];
  error?: string;
}

/** Full benchmark report, suitable for JSON or the markdown summary. */
export interface StickerBenchmarkReport {
  generatedAt: string;
  engine: StickerEngineStatus;
  environment: BenchmarkEnvironment;
  iterations: number;
  fixtures: StickerFixtureBenchmark[];
  aggregate: StickerMetricsSnapshot;
  ok: boolean;
}

export interface StickerBenchmarkOptions {
  fixturesDir?: string;
  iterations?: number;
  /** Restrict the run to these fixture ids. */
  fixtureIds?: string[];
}

/** First line of a command's version output, or `not found`. */
function commandVersion(command: string, args: string[] = ['-version']): string {
  const result = spawnSync(command, args, { encoding: 'utf-8' });
  if (result.status !== 0) return 'not found';
  return (result.stdout ?? result.stderr ?? '').split('\n')[0]?.trim() || 'unknown';
}

/** Git revision of the working tree, when running inside a clone. */
function gitSha(): string {
  const result = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf-8' });
  return result.status === 0 ? (result.stdout ?? '').trim() : 'unknown';
}

/** Captures the metadata that affects encoder timings. */
export function collectBenchmarkEnvironment(): BenchmarkEnvironment {
  return {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    cpus: os.cpus().length,
    totalMemoryBytes: os.totalmem(),
    ffmpeg: commandVersion('ffmpeg'),
    img2webp: commandVersion('img2webp'),
    gitSha: gitSha(),
  };
}

/** Encodes a fixture once and returns the visual output. */
async function encodeFixture(service: StickerService, fixture: StickerFixture, dir: string) {
  const input = readFileSync(resolveStickerFixturePath(dir, fixture.file));
  if (fixture.kind === 'audio' && fixture.visual) {
    const visual = readFileSync(resolveStickerFixturePath(dir, fixture.visual));
    const parts = await service.createAudioSticker({ visual, audio: input });
    return parts.sticker;
  }
  return service.createSticker(input);
}

/** Checks the encoded output against the manifest expectations. */
async function validateFixture(fixture: StickerFixture, output: Buffer): Promise<string[]> {
  const problems: string[] = [];
  const probe = await probeWebp(output);
  if (!probe) {
    return ['output is not a readable WebP'];
  }

  if (probe.animated !== fixture.expect.animated) {
    problems.push(`animated=${probe.animated}, expected ${fixture.expect.animated}`);
  }
  if (fixture.expect.alpha !== undefined && probe.hasAlpha !== fixture.expect.alpha) {
    problems.push(`alpha=${probe.hasAlpha}, expected ${fixture.expect.alpha}`);
  }
  if (fixture.expect.minFrames !== undefined && probe.frames < fixture.expect.minFrames) {
    problems.push(`frames=${probe.frames}, expected >= ${fixture.expect.minFrames}`);
  }
  return problems;
}

/** Aggregates the measured samples of one fixture. */
function summarise(
  fixture: StickerFixture,
  samples: readonly StickerSample[],
  problems: string[],
): StickerFixtureBenchmark {
  const durations = samples.map(s => s.durationMs);
  const cpu = samples.map(s => s.cpuSeconds);
  const outputs = samples.filter(s => s.ok).map(s => s.outputBytes);
  const failures = samples.filter(s => !s.ok).length;

  return {
    id: fixture.id,
    kind: fixture.kind,
    ok: failures === 0 && problems.length === 0,
    samples: samples.length,
    durationMs: {
      p50: percentile(durations, 50),
      p95: percentile(durations, 95),
      max: durations.length > 0 ? Math.max(...durations) : 0,
    },
    cpuSeconds: {
      p50: percentile(cpu, 50),
      total: cpu.reduce((sum, value) => sum + value, 0),
    },
    outputBytes: {
      p50: percentile(outputs, 50),
      max: outputs.length > 0 ? Math.max(...outputs) : 0,
    },
    failures,
    problems,
  };
}

/**
 * Runs every fixture once as a warm-up, then measures `iterations` runs.
 *
 * The requested engine is probed first: without it, `STICKER_ENGINE=rust`
 * would resolve to TS with `rust-not-available` and the report would silently
 * measure the fallback. The sidecar is closed on the way out so a CLI run does
 * not hang on the child process.
 *
 * Failures are recorded per fixture instead of aborting the whole run, so one
 * broken case still produces a report for the rest.
 */
export async function runStickerBenchmark(
  options: StickerBenchmarkOptions = {},
): Promise<StickerBenchmarkReport> {
  await initializeStickerEngine();
  try {
    return await measureStickerBenchmark(options);
  } finally {
    stickerSidecar.close();
  }
}

/** Measures the selected fixtures sequentially, without cross-load skew. */
async function measureStickerBenchmark(
  options: StickerBenchmarkOptions,
): Promise<StickerBenchmarkReport> {
  const dir = options.fixturesDir ?? DEFAULT_STICKER_FIXTURES_DIR;
  const iterations = Math.max(1, options.iterations ?? 3);
  const manifest = loadStickerFixtures(dir);
  const selected = options.fixtureIds?.length
    ? manifest.fixtures.filter(fixture => options.fixtureIds?.includes(fixture.id))
    : manifest.fixtures;

  if (selected.length === 0) {
    throw new Error('No sticker fixtures selected');
  }

  const service = new StickerService();
  const aggregate = new StickerMetricsCollector();
  const results: StickerFixtureBenchmark[] = [];

  for (const fixture of selected) {
    const { result, samples } = await measureFixture(service, fixture, dir, iterations);
    for (const sample of samples) aggregate.record(sample);
    results.push(result);
  }

  return {
    generatedAt: new Date().toISOString(),
    engine: getStickerEngineStatus(),
    environment: collectBenchmarkEnvironment(),
    iterations,
    fixtures: results,
    aggregate: aggregate.snapshot(),
    ok: results.every(result => result.ok),
  };
}

/** Encodes one fixture and returns its summary plus the recorded samples. */
async function measureFixture(
  service: StickerService,
  fixture: StickerFixture,
  dir: string,
  iterations: number,
): Promise<{ result: StickerFixtureBenchmark; samples: readonly StickerSample[] }> {
  const problems: string[] = [];
  try {
    const warmup = await encodeFixture(service, fixture, dir);
    const before = stickerMetrics.getSamples().length;
    let lastOutput: Buffer = warmup;
    for (let i = 0; i < iterations; i++) {
      lastOutput = await encodeFixture(service, fixture, dir);
    }
    problems.push(...(await validateFixture(fixture, lastOutput)));

    const samples = stickerMetrics.getSamples().slice(before);
    return { result: summarise(fixture, samples, problems), samples };
  } catch (error) {
    return { result: failedFixture(fixture, error, problems), samples: [] };
  }
}

/** Builds the report row for a fixture that could not be measured. */
function failedFixture(
  fixture: StickerFixture,
  error: unknown,
  problems: string[],
): StickerFixtureBenchmark {
  const message = error instanceof Error ? error.message : String(error);
  const missingBinary = fixture.kind === 'audio' && /IMG2WEBP_MISSING/.test(message);
  return {
    id: fixture.id,
    kind: fixture.kind,
    ok: missingBinary,
    skipped: missingBinary,
    skipReason: missingBinary ? 'img2webp no instalado' : undefined,
    samples: 0,
    durationMs: { p50: 0, p95: 0, max: 0 },
    cpuSeconds: { p50: 0, total: 0 },
    outputBytes: { p50: 0, max: 0 },
    failures: missingBinary ? 0 : 1,
    problems,
    error: missingBinary ? undefined : message,
  };
}

/**
 * The benchmark reads the samples recorded by the service, so durations, CPU
 * and RSS are the real ones instead of timings taken around the call.
 */

/** Formats a byte count for reports. */
export function formatBytes(bytes: number): string {
  if (bytes < 1_000) return `${bytes} B`;
  if (bytes < 1_000_000) return `${(bytes / 1_000).toFixed(1)} KB`;
  return `${(bytes / 1_000_000).toFixed(2)} MB`;
}

/** Markdown table used by the CLI and the baseline document. */
export function formatBenchmarkTable(report: StickerBenchmarkReport): string {
  const lines = [
    '| Fixture | p50 | p95 | CPU p50 | RSS p95 | Output p50 | Fail |',
    '|---|---:|---:|---:|---:|---:|---:|',
  ];
  for (const fixture of report.fixtures) {
    lines.push(
      `| ${fixture.id} | ${fixture.durationMs.p50.toFixed(0)} ms | ` +
        `${fixture.durationMs.p95.toFixed(0)} ms | ` +
        `${fixture.cpuSeconds.p50.toFixed(3)} s | ` +
        `${formatBytes(report.aggregate.rssPeakBytes.p95)} | ` +
        `${formatBytes(fixture.outputBytes.p50)} | ` +
        `${fixture.skipped ? 'skip' : fixture.failures} |`,
    );
  }
  return lines.join('\n');
}

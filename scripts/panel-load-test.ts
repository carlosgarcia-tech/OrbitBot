/**
 * panel-load-test.ts
 *
 * Manual load check for the panel API. It runs a fixed request budget against
 * one or more paths with a bounded worker pool and prints throughput and
 * latency percentiles. No extra dependency: Node's fetch is enough.
 *
 * Usage:
 *   npx tsx scripts/panel-load-test.ts \
 *     --path /api/health --path /api/metrics/stickers \
 *     --token "$PANEL_WEBHOOK_TOKEN" --requests 500 --concurrency 20
 *
 * @author **Carlos G**
 */

import { summarizeLoadTest, type LoadSample } from '../src/utils/loadTestSummary.js';

interface Options {
  baseUrl: string;
  paths: string[];
  token?: string;
  requests: number;
  concurrency: number;
}

const DEFAULT_BASE_URL = 'http://127.0.0.1:3000';

/** Parses `--flag value` arguments with the defaults used by the runbook. */
function parseArgs(argv: string[]): Options {
  const options: Options = {
    baseUrl: DEFAULT_BASE_URL,
    paths: ['/api/health'],
    requests: 200,
    concurrency: 10,
  };

  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (flag === undefined || value === undefined) continue;

    if (flag === '--url') options.baseUrl = value;
    else if (flag === '--path') {
      if (options.paths.length === 1 && options.paths[0] === '/api/health') options.paths = [];
      options.paths.push(value);
    } else if (flag === '--token') options.token = value;
    else if (flag === '--requests') options.requests = Math.max(1, parseInt(value, 10) || 1);
    else if (flag === '--concurrency') options.concurrency = Math.max(1, parseInt(value, 10) || 1);
    else continue;

    index++;
  }

  return options;
}

/** Percentile formatting with one decimal. */
function ms(value: number): string {
  return `${value.toFixed(1)}ms`;
}

async function runRequest(options: Options, path: string): Promise<LoadSample> {
  const started = performance.now();
  try {
    const response = await fetch(`${options.baseUrl}${path}`, {
      headers: options.token ? { 'x-api-token': options.token } : {},
    });
    await response.arrayBuffer();
    return { durationMs: performance.now() - started, ok: response.ok };
  } catch {
    return { durationMs: performance.now() - started, ok: false };
  }
}

/** Runs the budget with `concurrency` workers pulling from a shared cursor. */
async function runLoadTest(options: Options): Promise<LoadSample[]> {
  const samples: LoadSample[] = [];
  let cursor = 0;

  const worker = async (): Promise<void> => {
    for (;;) {
      const requestIndex = cursor++;
      if (requestIndex >= options.requests) return;
      const path = options.paths[requestIndex % options.paths.length] ?? '/api/health';
      samples.push(await runRequest(options, path));
    }
  };

  await Promise.all(Array.from({ length: options.concurrency }, () => worker()));
  return samples;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  console.log(
    `[load] ${options.requests} requests, concurrency ${options.concurrency}, ` +
      `paths ${options.paths.join(', ')} at ${options.baseUrl}`,
  );

  const started = performance.now();
  const samples = await runLoadTest(options);
  const elapsedMs = performance.now() - started;
  const summary = summarizeLoadTest(samples, elapsedMs);

  console.log(
    `[load] ok=${summary.ok} failed=${summary.failed} ` +
      `rps=${summary.requestsPerSecond.toFixed(1)} ` +
      `p50=${ms(summary.p50)} p95=${ms(summary.p95)} p99=${ms(summary.p99)} max=${ms(summary.max)}`,
  );

  if (summary.failed > 0) {
    console.error('[load] failures detected; check the panel logs and rate limit');
    process.exitCode = 1;
  }
}

void main();

/**
 * sticker-benchmark.ts
 *
 * CLI for the reproducible sticker baseline.
 *
 * Usage:
 *   npm run sticker:benchmark -- [--iterations 3] [--fixtures static,animation]
 *                                 [--out reports/sticker-baseline.json]
 *
 * The JSON report also carries the environment metadata; `docs/STICKER_BASELINE.md`
 * explains how to turn it into the committed summary.
 *
 * @author **Carlos G**
 */

import { mkdirSync, writeFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { parseArgs } from 'util';
import {
  formatBenchmarkTable,
  runStickerBenchmark,
} from '../src/services/media/stickerBenchmark.js';

const { values } = parseArgs({
  options: {
    iterations: { type: 'string' },
    fixtures: { type: 'string' },
    out: { type: 'string' },
  },
});

const iterations = Number.parseInt(values.iterations ?? '3', 10);
const out = resolve(values.out ?? 'reports/sticker-baseline.json');
const fixtureIds = values.fixtures
  ?.split(',')
  .map(id => id.trim())
  .filter(Boolean);

const report = await runStickerBenchmark({
  iterations: Number.isFinite(iterations) ? iterations : 3,
  fixtureIds,
});

console.info(formatBenchmarkTable(report));
console.info('');
console.info(
  `engine=${report.engine.active} requested=${report.engine.requested} ` +
    `fallback=${report.engine.fallback} node=${report.environment.node} ` +
    `arch=${report.environment.arch} ffmpeg="${report.environment.ffmpeg}"`,
);

mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`, 'utf-8');
console.info(`report: ${out}`);

if (!report.ok) {
  console.error('Sticker benchmark failed: some fixtures did not meet their expectations');
  process.exitCode = 1;
}

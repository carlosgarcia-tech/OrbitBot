/**
 * stickerBenchmark.test.ts
 *
 * Smoke test of the baseline runner: one fixture, one measured iteration and
 * a report that a human can paste into the docs.
 *
 * @author **Carlos G**
 */

import { describe, expect, it } from 'vitest';
import {
  formatBenchmarkTable,
  runStickerBenchmark,
} from '../../../src/services/media/stickerBenchmark.js';

describe('runStickerBenchmark', () => {
  it('measures one fixture and reports environment and shape', async () => {
    const report = await runStickerBenchmark({
      iterations: 1,
      fixtureIds: ['static'],
    });

    expect(report.ok).toBe(true);
    expect(report.iterations).toBe(1);
    expect(report.environment.node).toBe(process.version);
    expect(report.environment.arch).toBe(process.arch);
    expect(['ts', 'rust']).toContain(report.engine.active);
    expect(report.fixtures).toHaveLength(1);

    const [fixture] = report.fixtures;
    expect(fixture).toMatchObject({ id: 'static', kind: 'image', ok: true, samples: 1 });
    expect(fixture!.durationMs.p50).toBeGreaterThan(0);
    expect(fixture!.outputBytes.p50).toBeGreaterThan(0);
    expect(report.aggregate.sampleCount).toBe(1);

    expect(formatBenchmarkTable(report)).toContain('| static |');
  });

  it('rejects an empty selection instead of reporting an empty baseline', async () => {
    await expect(runStickerBenchmark({ fixtureIds: ['missing'] })).rejects.toThrow(
      /No sticker fixtures selected/,
    );
  });
});

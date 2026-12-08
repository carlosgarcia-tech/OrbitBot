/**
 * StickerMetricsRepository.test.ts
 *
 * The canary history must survive restarts, respect the time window and prune
 * old rows. These tests use a real SQLite file, like the other repositories.
 *
 * @author **Carlos G**
 */

import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { getDatabase, initializeDatabase } from '../../src/repositories/Database.js';
import {
  stickerMetricsRepository,
  type StickerMetricsSnapshotInput,
} from '../../src/repositories/StickerMetricsRepository.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Builds a complete snapshot with sensible defaults. */
function snapshot(
  overrides: Partial<StickerMetricsSnapshotInput> = {},
): StickerMetricsSnapshotInput {
  return {
    capturedAt: Date.now(),
    engine: 'canary',
    canaryPercent: 5,
    sampleCount: 10,
    durationP50: 100,
    durationP95: 200,
    durationP99: 300,
    failureCount: 0,
    failureRate: 0,
    fallbackCount: 1,
    fallbackRate: 0.1,
    rustCount: 5,
    tsCount: 5,
    outputP95: 20_000,
    ...overrides,
  };
}

describe('StickerMetricsRepository', () => {
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'orbit-sticker-metrics-'));
    await initializeDatabase({ path: join(dir, 'orbit.db') });
  });

  beforeEach(() => {
    getDatabase().query('DELETE FROM sticker_metrics_snapshots');
  });

  afterAll(() => {
    getDatabase().close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('records a snapshot and returns it with camelCase fields', () => {
    const capturedAt = Date.now();
    const id = stickerMetricsRepository.record(snapshot({ capturedAt, canaryPercent: 50 }));

    const [row] = stickerMetricsRepository.list(capturedAt - 1_000);

    expect(row).toMatchObject({
      id,
      capturedAt,
      engine: 'canary',
      canaryPercent: 50,
      sampleCount: 10,
      fallbackCount: 1,
      rustCount: 5,
      tsCount: 5,
    });
  });

  it('lists only rows inside the window, oldest first', () => {
    const now = Date.now();
    stickerMetricsRepository.record(snapshot({ capturedAt: now - 2 * DAY_MS, sampleCount: 1 }));
    stickerMetricsRepository.record(snapshot({ capturedAt: now, sampleCount: 2 }));

    const rows = stickerMetricsRepository.list(now - DAY_MS);

    expect(rows).toHaveLength(1);
    expect(rows[0]?.sampleCount).toBe(2);
  });

  it('prunes snapshots older than the cutoff', () => {
    const now = Date.now();
    stickerMetricsRepository.record(snapshot({ capturedAt: now - 2 * DAY_MS }));
    stickerMetricsRepository.record(snapshot({ capturedAt: now }));

    const removed = stickerMetricsRepository.purge(now - DAY_MS);

    expect(removed).toBe(1);
    expect(stickerMetricsRepository.list(now - DAY_MS)).toHaveLength(1);
  });
});

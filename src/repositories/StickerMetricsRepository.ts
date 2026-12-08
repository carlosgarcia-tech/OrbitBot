/**
 * StickerMetricsRepository.ts
 *
 * Persists hourly sticker metrics snapshots so canary evidence survives a
 * restart. The in-memory window in `stickerMetrics.ts` remains the live view;
 * this table answers "how did the 5% step compare with 50% last week?".
 *
 * @author **Carlos G**
 * @created 2026-12-08
 */

import { getDatabase } from './Database.js';

/** One snapshot row, already mapped to camelCase for callers. */
export interface StickerMetricsSnapshotRecord {
  id: number;
  capturedAt: number;
  engine: string;
  canaryPercent: number;
  sampleCount: number;
  durationP50: number;
  durationP95: number;
  durationP99: number;
  failureCount: number;
  failureRate: number;
  fallbackCount: number;
  fallbackRate: number;
  rustCount: number;
  tsCount: number;
  outputP95: number;
}

/** Fields required to persist one snapshot. */
export type StickerMetricsSnapshotInput = Omit<StickerMetricsSnapshotRecord, 'id'>;

/** Raw SQLite row; values arrive with snake_case column names. */
interface SnapshotRow {
  id: number;
  captured_at: number;
  engine: string;
  canary_percent: number;
  sample_count: number;
  duration_p50: number;
  duration_p95: number;
  duration_p99: number;
  failure_count: number;
  failure_rate: number;
  fallback_count: number;
  fallback_rate: number;
  rust_count: number;
  ts_count: number;
  output_p95: number;
}

/** How long canary snapshots are kept for post-rollout review. */
export const STICKER_SNAPSHOT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** Default number of rows returned by {@link list}. */
export const STICKER_SNAPSHOT_DEFAULT_LIMIT = 500;

export class StickerMetricsRepository {
  private static instance: StickerMetricsRepository;

  private constructor() {}

  /** Returns the process-wide repository. */
  static getInstance(): StickerMetricsRepository {
    if (!StickerMetricsRepository.instance) {
      StickerMetricsRepository.instance = new StickerMetricsRepository();
    }
    return StickerMetricsRepository.instance;
  }

  /**
   * Inserts one snapshot.
   *
   * @param snapshot Metrics captured by the caller.
   * @returns Row id assigned by SQLite.
   * @throws Propagates SQLite errors so the cleanup sweep can log them.
   */
  record(snapshot: StickerMetricsSnapshotInput): number {
    const result = getDatabase().query(
      `INSERT INTO sticker_metrics_snapshots (
        captured_at, engine, canary_percent, sample_count,
        duration_p50, duration_p95, duration_p99,
        failure_count, failure_rate, fallback_count, fallback_rate,
        rust_count, ts_count, output_p95
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      {
        params: [
          snapshot.capturedAt,
          snapshot.engine,
          snapshot.canaryPercent,
          snapshot.sampleCount,
          snapshot.durationP50,
          snapshot.durationP95,
          snapshot.durationP99,
          snapshot.failureCount,
          snapshot.failureRate,
          snapshot.fallbackCount,
          snapshot.fallbackRate,
          snapshot.rustCount,
          snapshot.tsCount,
          snapshot.outputP95,
        ],
      },
    );
    return result.lastInsertRowid;
  }

  /**
   * Returns the snapshots captured at or after `since`, oldest first.
   *
   * @param since Epoch milliseconds lower bound.
   * @param limit Maximum rows; the caller clamps it to a safe range.
   */
  list(
    since: number,
    limit: number = STICKER_SNAPSHOT_DEFAULT_LIMIT,
  ): StickerMetricsSnapshotRecord[] {
    const rows = getDatabase().fetchAll<SnapshotRow>(
      `SELECT * FROM sticker_metrics_snapshots
       WHERE captured_at >= ?
       ORDER BY captured_at ASC, id ASC
       LIMIT ?`,
      { params: [since, limit] },
    );
    return rows.map(toRecord);
  }

  /**
   * Deletes snapshots older than the retention window.
   *
   * @param before Epoch milliseconds cutoff (exclusive).
   * @returns Number of deleted rows.
   */
  purge(before: number): number {
    const result = getDatabase().query(
      'DELETE FROM sticker_metrics_snapshots WHERE captured_at < ?',
      { params: [before] },
    );
    return result.changes;
  }
}

/** Maps a SQLite row to the public record shape. */
function toRecord(row: SnapshotRow): StickerMetricsSnapshotRecord {
  return {
    id: row.id,
    capturedAt: row.captured_at,
    engine: row.engine,
    canaryPercent: row.canary_percent,
    sampleCount: row.sample_count,
    durationP50: row.duration_p50,
    durationP95: row.duration_p95,
    durationP99: row.duration_p99,
    failureCount: row.failure_count,
    failureRate: row.failure_rate,
    fallbackCount: row.fallback_count,
    fallbackRate: row.fallback_rate,
    rustCount: row.rust_count,
    tsCount: row.ts_count,
    outputP95: row.output_p95,
  };
}

/** Process-wide repository, matching the other data-layer singletons. */
export const stickerMetricsRepository = StickerMetricsRepository.getInstance();

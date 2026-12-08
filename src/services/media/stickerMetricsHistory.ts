/**
 * stickerMetricsHistory.ts
 *
 * Hourly persistence for the sticker metrics window.
 *
 * The canary rollout takes days, so the in-memory window is not enough evidence:
 * the cleanup sweep stores one aggregate row per hour and the panel can ask for
 * the last N hours without keeping every sticker in SQLite.
 *
 * @author **Carlos G**
 * @created 2026-12-08
 */

import {
  stickerMetricsRepository,
  type StickerMetricsSnapshotRecord,
} from '@/repositories/StickerMetricsRepository.js';
import { getStickerEngineStatus } from './stickerEngine.js';
import { stickerMetrics } from './stickerMetrics.js';

/** Default history window used by the panel and the endpoint. */
export const DEFAULT_HISTORY_HOURS = 168;
/** Upper bound keeps an accidental `?hours=999999` from scanning everything. */
export const MAX_HISTORY_HOURS = 720;
const HOUR_MS = 60 * 60 * 1000;

/**
 * Validates the `hours` query parameter.
 *
 * @param raw Value from the query string.
 * @returns A whole number in [1, MAX_HISTORY_HOURS], or the default.
 */
export function parseHistoryHours(raw: unknown): number {
  const value = String(raw ?? '').trim();
  if (!/^\d+$/.test(value)) return DEFAULT_HISTORY_HOURS;
  const hours = Number.parseInt(value, 10);
  return hours >= 1 && hours <= MAX_HISTORY_HOURS ? hours : DEFAULT_HISTORY_HOURS;
}

export class StickerMetricsHistoryService {
  private static instance: StickerMetricsHistoryService;

  private constructor() {}

  /** Returns the process-wide service. */
  static getInstance(): StickerMetricsHistoryService {
    if (!StickerMetricsHistoryService.instance) {
      StickerMetricsHistoryService.instance = new StickerMetricsHistoryService();
    }
    return StickerMetricsHistoryService.instance;
  }

  /**
   * Stores one aggregate row when the current window has samples.
   *
   * Empty windows are skipped: an idle bot would otherwise fill the table with
   * identical zero rows. The caller owns retention.
   *
   * @param now Capture instant, injectable for tests.
   * @returns Inserted row id, or null when there was nothing to record.
   */
  capture(now: number = Date.now()): number | null {
    const snapshot = stickerMetrics.snapshot();
    if (snapshot.sampleCount === 0) return null;

    const status = getStickerEngineStatus();
    return stickerMetricsRepository.record({
      capturedAt: now,
      engine: status.requested,
      canaryPercent: status.canaryPercent,
      sampleCount: snapshot.sampleCount,
      durationP50: snapshot.durationMs.p50,
      durationP95: snapshot.durationMs.p95,
      durationP99: snapshot.durationMs.p99,
      failureCount: snapshot.failure.count,
      failureRate: snapshot.failure.rate,
      fallbackCount: snapshot.fallback.count,
      fallbackRate: snapshot.fallback.rate,
      rustCount: snapshot.byEngine.rust.count,
      tsCount: snapshot.byEngine.ts.count,
      outputP95: snapshot.outputBytes.p95,
    });
  }

  /**
   * Returns the persisted snapshots inside the requested window.
   *
   * @param hours Window size; callers validate it with {@link parseHistoryHours}.
   */
  list(hours: number = DEFAULT_HISTORY_HOURS): StickerMetricsSnapshotRecord[] {
    return stickerMetricsRepository.list(Date.now() - hours * HOUR_MS);
  }
}

/** Process-wide service shared by the cleanup sweep and the panel. */
export const stickerMetricsHistory = StickerMetricsHistoryService.getInstance();

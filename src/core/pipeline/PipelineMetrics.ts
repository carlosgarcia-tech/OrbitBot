/**
 * PipelineMetrics.ts
 *
 * Aggregates and reports the counters owned by the inbound message pipeline:
 * the periodic stats line, the lateral-work counters and the per-command
 * timings exposed to the panel.
 *
 * Keeping this out of the orchestration module leaves the pipeline with one
 * responsibility: wiring listener events to the right stage.
 *
 * @author **Carlos G**
 * @github carlosgarcia-tech
 * @tiktok carlos.grcia0
 * @instagram carlos.gxv
 * @created 2026-03-16
 */

import { logger } from '@/utils/logger.js';
import { getAudioResponseStats } from '@/handlers/AudioResponseHandler.js';
import { antiDeleteService } from '@/services/system/AntiDeleteService.js';
import type { CommandMetric, PipelineStats } from './types.js';

/** Minimum interval between periodic metrics lines. */
const STATS_LOG_INTERVAL_MS = 300000;

/** One command entry as exposed to the panel. */
export interface CommandMetricsEntry {
  command: string;
  count: number;
  /** Sum of every run, in milliseconds (kept so the panel can show totals). */
  totalTime: number;
  avgTime: number;
  errors: number;
}

export class PipelineMetrics {
  /**
   * @param stats Shared counters, mutated in place so WhatsAppClient observes
   *   the same object.
   * @param commandMetrics Per-command aggregates, shared with the client.
   * @param logStats Callback that writes the client's aggregated stats line.
   */
  constructor(
    private readonly stats: PipelineStats,
    private readonly commandMetrics: Map<string, CommandMetric>,
    private readonly logStats: () => void,
  ) {}

  /**
   * Flushes the aggregated metrics line at most once per interval.
   */
  maybeLog(): void {
    if (Date.now() - this.stats.lastStatsLog <= STATS_LOG_INTERVAL_MS) return;
    this.logStats();
    this.logLateralStats();
    this.stats.lastStatsLog = Date.now();
  }

  /**
   * Records one command run so the panel can show counts, averages and errors.
   *
   * @param name Command name.
   * @param time Elapsed milliseconds.
   * @param error Whether the run failed.
   */
  trackCommand(name: string, time: number, error: boolean): void {
    const existing = this.commandMetrics.get(name) || { count: 0, totalTime: 0, errors: 0 };
    this.commandMetrics.set(name, {
      count: existing.count + 1,
      totalTime: existing.totalTime + time,
      errors: existing.errors + (error ? 1 : 0),
    });
  }

  /**
   * Snapshot of the per-command aggregates for the panel.
   *
   * @returns One entry per command, with the average time rounded.
   */
  getCommandMetrics(): CommandMetricsEntry[] {
    return Array.from(this.commandMetrics.entries()).map(([command, data]) => ({
      command,
      count: data.count,
      totalTime: data.totalTime,
      avgTime: data.count > 0 ? Math.round(data.totalTime / data.count) : 0,
      errors: data.errors,
    }));
  }

  /**
   * Periodic counters for the work avoided before the command path:
   * messages dropped by the listener gate, group-settings reads skipped by the
   * audio trigger pre-check, and anti-delete download state.
   */
  private logLateralStats(): void {
    const audio = getAudioResponseStats();
    const antiDelete = antiDeleteService.getStats();
    logger.info(
      `[proc] lateral-skip=${this.stats.lateralSkipped} audio-skip=${audio.settingsSkipped} ` +
        `adl-active=${antiDelete.activeDownloads} adl-too-big=${antiDelete.skippedTooLarge}`,
    );
  }
}

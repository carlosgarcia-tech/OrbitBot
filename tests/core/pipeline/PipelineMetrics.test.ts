/**
 * PipelineMetrics.test.ts
 *
 * Unit tests for the pipeline metrics tracker: log interval, lateral counters
 * and per-command aggregates.
 *
 * @author **Carlos G** ⭐
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PipelineMetrics } from '../../../src/core/pipeline/PipelineMetrics.js';
import type { CommandMetric, PipelineStats } from '../../../src/core/pipeline/types.js';

const createStats = (lastStatsLog = Date.now()): PipelineStats => ({
  messagesReceived: 0,
  messagesProcessed: 0,
  commandsExecuted: 0,
  errorsCount: 0,
  spamBlocked: 0,
  totalProcessingTime: 0,
  lastStatsLog,
  lateralSkipped: 0,
});

describe('PipelineMetrics', () => {
  let stats: PipelineStats;
  let commandMetrics: Map<string, CommandMetric>;
  let logStats: ReturnType<typeof vi.fn<() => void>>;
  let metrics: PipelineMetrics;

  beforeEach(() => {
    stats = createStats();
    commandMetrics = new Map();
    logStats = vi.fn<() => void>();
    metrics = new PipelineMetrics(stats, commandMetrics, logStats);
  });

  describe('maybeLog', () => {
    it('does nothing before the log interval elapses', () => {
      const before = stats.lastStatsLog;

      metrics.maybeLog();

      expect(logStats).not.toHaveBeenCalled();
      expect(stats.lastStatsLog).toBe(before);
    });

    it('logs and records the timestamp once the interval has elapsed', () => {
      stats.lastStatsLog = 0;

      metrics.maybeLog();

      expect(logStats).toHaveBeenCalledTimes(1);
      expect(stats.lastStatsLog).toBeGreaterThan(0);
    });

    it('does not log twice within the same interval', () => {
      stats.lastStatsLog = 0;

      metrics.maybeLog();
      metrics.maybeLog();

      expect(logStats).toHaveBeenCalledTimes(1);
    });
  });

  describe('trackCommand', () => {
    it('aggregates count, total time and errors per command', () => {
      metrics.trackCommand('ping', 100, false);
      metrics.trackCommand('ping', 300, true);

      expect(commandMetrics.get('ping')).toEqual({ count: 2, totalTime: 400, errors: 1 });
    });

    it('keeps commands independent', () => {
      metrics.trackCommand('ping', 100, false);
      metrics.trackCommand('pong', 50, true);

      expect(metrics.getCommandMetrics()).toEqual(
        expect.arrayContaining([
          { command: 'ping', count: 1, totalTime: 100, avgTime: 100, errors: 0 },
          { command: 'pong', count: 1, totalTime: 50, avgTime: 50, errors: 1 },
        ]),
      );
    });
  });

  describe('getCommandMetrics', () => {
    it('rounds the average time and exposes one entry per command', () => {
      metrics.trackCommand('ping', 10, false);
      metrics.trackCommand('ping', 11, false);

      expect(metrics.getCommandMetrics()).toEqual([
        { command: 'ping', count: 2, totalTime: 21, avgTime: 11, errors: 0 },
      ]);
    });

    it('returns an empty snapshot when no command has run', () => {
      expect(metrics.getCommandMetrics()).toEqual([]);
    });
  });
});

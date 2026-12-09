/**
 * stickerMetricsHistory.test.ts
 *
 * The canary needs hourly evidence that survives restarts and a bounded query
 * window. These tests cover the parser, the capture guard for empty windows and
 * the HTTP route that feeds the panel.
 *
 * @author **Carlos G**
 */

import express from 'express';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/config/env.js', () => ({
  env: {
    STICKER_ENGINE: 'ts',
    STICKER_CANARY_PERCENT: 5,
    STICKER_SIDECAR_PATH: undefined,
    STICKER_SHADOW_RATE: 0.01,
    STICKER_SHADOW_SSIM: false,
  },
}));

import { getDatabase, initializeDatabase } from '../../../src/repositories/Database.js';
import { stickerMetricsRepository } from '../../../src/repositories/StickerMetricsRepository.js';
import { stickerMetricsHistoryHandler } from '../../../src/services/media/stickerMetricsEndpoint.js';
import {
  DEFAULT_HISTORY_HOURS,
  MAX_HISTORY_HOURS,
  parseHistoryHours,
  stickerMetricsHistory,
} from '../../../src/services/media/stickerMetricsHistory.js';
import { stickerMetrics } from '../../../src/services/media/stickerMetrics.js';

interface StickerHistoryBody {
  hours: number;
  snapshots: Array<{ engine: string; canaryPercent: number; sampleCount: number }>;
}

describe('parseHistoryHours', () => {
  it('accepts whole numbers inside the range', () => {
    expect(parseHistoryHours('1')).toBe(1);
    expect(parseHistoryHours('24')).toBe(24);
    expect(parseHistoryHours(String(MAX_HISTORY_HOURS))).toBe(MAX_HISTORY_HOURS);
  });

  it('falls back for missing, malformed or out-of-range values', () => {
    expect(parseHistoryHours(undefined)).toBe(DEFAULT_HISTORY_HOURS);
    expect(parseHistoryHours('')).toBe(DEFAULT_HISTORY_HOURS);
    expect(parseHistoryHours('abc')).toBe(DEFAULT_HISTORY_HOURS);
    expect(parseHistoryHours('1.5')).toBe(DEFAULT_HISTORY_HOURS);
    expect(parseHistoryHours('0')).toBe(DEFAULT_HISTORY_HOURS);
    expect(parseHistoryHours(String(MAX_HISTORY_HOURS + 1))).toBe(DEFAULT_HISTORY_HOURS);
  });
});

describe('StickerMetricsHistoryService', () => {
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'orbit-sticker-history-'));
    await initializeDatabase({ path: join(dir, 'orbit.db') });
  });

  beforeEach(() => {
    getDatabase().query('DELETE FROM sticker_metrics_snapshots');
    stickerMetrics.reset();
  });

  afterAll(() => {
    getDatabase().close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('records nothing when the window is empty', () => {
    expect(stickerMetricsHistory.capture()).toBeNull();
    expect(stickerMetricsRepository.list(0)).toHaveLength(0);
  });

  it('stores the aggregate with the requested engine and canary percentage', () => {
    stickerMetrics.record({
      engine: 'rust',
      kind: 'audio',
      durationMs: 120,
      cpuSeconds: 0.02,
      rssPeakBytes: 2_000,
      inputBytes: 10,
      outputBytes: 30_000,
      ok: true,
      at: Date.now(),
    });

    const now = Date.now();
    const id = stickerMetricsHistory.capture(now);

    expect(id).not.toBeNull();
    const [row] = stickerMetricsRepository.list(now - 1_000);
    expect(row).toMatchObject({
      capturedAt: now,
      engine: 'ts',
      canaryPercent: 5,
      sampleCount: 1,
      rustCount: 1,
      tsCount: 0,
    });
  });
});

describe('GET /api/metrics/stickers/history', () => {
  let server: Server;
  let baseUrl: string;
  let dir: string;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), 'orbit-sticker-history-http-'));
    await initializeDatabase({ path: join(dir, 'orbit.db') });

    const app = express();
    app.get('/api/metrics/stickers/history', stickerMetricsHistoryHandler);
    server = app.listen(0);
    await new Promise<void>(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  beforeEach(() => {
    getDatabase().query('DELETE FROM sticker_metrics_snapshots');
  });

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    getDatabase().close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('returns the requested window with oldest-first snapshots', async () => {
    const now = Date.now();
    stickerMetricsRepository.record({
      capturedAt: now - 60_000,
      engine: 'canary',
      canaryPercent: 5,
      sampleCount: 3,
      durationP50: 100,
      durationP95: 200,
      durationP99: 300,
      failureCount: 0,
      failureRate: 0,
      fallbackCount: 0,
      fallbackRate: 0,
      rustCount: 1,
      tsCount: 2,
      outputP95: 20_000,
    });

    const response = await fetch(`${baseUrl}/api/metrics/stickers/history?hours=2`);
    const body = (await response.json()) as StickerHistoryBody;

    expect(response.status).toBe(200);
    expect(body.hours).toBe(2);
    expect(body.snapshots).toHaveLength(1);
    expect(body.snapshots[0]).toMatchObject({ engine: 'canary', canaryPercent: 5, sampleCount: 3 });
  });

  it('uses the default window for an invalid hours value', async () => {
    const response = await fetch(`${baseUrl}/api/metrics/stickers/history?hours=nope`);
    const body = (await response.json()) as StickerHistoryBody;

    expect(body.hours).toBe(DEFAULT_HISTORY_HOURS);
    expect(body.snapshots).toEqual([]);
  });
});

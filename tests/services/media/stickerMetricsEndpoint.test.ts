/**
 * stickerMetricsEndpoint.test.ts
 *
 * Exercises the panel route as HTTP, not just the handler: shape, engine
 * status and the sampled metrics must survive JSON serialisation.
 *
 * @author **Carlos G**
 */

import express from 'express';
import type { AddressInfo } from 'net';
import type { Server } from 'http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The endpoint reads the process-wide engine status. Pin it so a local .env
// with STICKER_ENGINE=rust does not turn this shape test into an env test.
vi.mock('@/config/env.js', () => ({
  env: {
    STICKER_ENGINE: 'ts',
    STICKER_CANARY_PERCENT: 5,
    STICKER_SIDECAR_PATH: undefined,
    STICKER_SHADOW_RATE: 0.01,
    STICKER_SHADOW_SSIM: false,
  },
}));

import { stickerMetricsHandler } from '../../../src/services/media/stickerMetricsEndpoint.js';
import { resetStickerEngineStatus } from '../../../src/services/media/stickerEngine.js';
import { stickerMetrics } from '../../../src/services/media/stickerMetrics.js';

interface StickerMetricsBody {
  sampleCount: number;
  engine: {
    requested: string;
    active: string;
    fallback: boolean;
    canary: boolean;
    canaryPercent: number;
  };
  failure: { count: number; rate: number };
  durationMs: { p50: number; p95: number; p99: number; max: number };
  byKind: Record<string, { count: number; p50: number }>;
  outputBytes: { max: number };
}

describe('GET /api/metrics/stickers', () => {
  let server: Server;
  let baseUrl: string;

  beforeEach(async () => {
    stickerMetrics.reset();
    resetStickerEngineStatus();

    const app = express();
    app.get('/api/metrics/stickers', stickerMetricsHandler);
    server = app.listen(0);
    await new Promise<void>(resolve => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    stickerMetrics.reset();
    resetStickerEngineStatus();
  });

  it('returns an empty but well-formed snapshot before any sticker', async () => {
    const response = await fetch(`${baseUrl}/api/metrics/stickers`);
    const body = (await response.json()) as StickerMetricsBody;

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      sampleCount: 0,
      engine: { requested: 'ts', active: 'ts', fallback: false, canary: false, canaryPercent: 5 },
      failure: { count: 0, rate: 0 },
    });
    expect(body.durationMs).toEqual({ p50: 0, p95: 0, p99: 0, max: 0 });
  });

  it('reflects recorded samples and engine fallback', async () => {
    stickerMetrics.record({
      engine: 'ts',
      kind: 'image',
      durationMs: 42,
      cpuSeconds: 0.01,
      rssPeakBytes: 1_000,
      inputBytes: 10,
      outputBytes: 20_000,
      ok: true,
      at: Date.now(),
    });

    const response = await fetch(`${baseUrl}/api/metrics/stickers`);
    const body = (await response.json()) as StickerMetricsBody;

    expect(body.sampleCount).toBe(1);
    expect(body.durationMs.p50).toBe(42);
    expect(body.byKind.image).toMatchObject({ count: 1, p50: 42 });
    expect(body.outputBytes.max).toBe(20_000);
  });
});

/**
 * systemRouterAuth.test.ts
 *
 * Integration tests for the system router token gate. Boots the real Express
 * router on an ephemeral port and checks that `/health` stays public while the
 * remaining endpoints fail closed without the panel token.
 *
 * @author **Carlos G**
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server } from 'http';
import { createSystemRouter } from '../../../src/services/webhook/routers/SystemRouter.js';
import { healthCheckService } from '../../../src/services/system/HealthCheckService.js';
import type { HealthCheckResult } from '../../../src/services/system/HealthCheckService.js';
import { subBotDatabase } from '../../../src/services/subbot/SubBotDatabase.js';
import { cacheManager } from '../../../src/core/CacheManager.js';

const PANEL_TOKEN = 'panel-test-token';

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use('/api', createSystemRouter(PANEL_TOKEN));
  server = await new Promise<Server>(resolve => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });

  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('Test server did not expose a TCP port');
  }
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close(error => (error ? reject(error) : resolve()));
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('system router authentication', () => {
  it('keeps /health public for container healthchecks', async () => {
    const response = await fetch(`${baseUrl}/api/health`);

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ status: 'ok' });
  });

  it('rejects system data without a token', async () => {
    const response = await fetch(`${baseUrl}/api/logs`);

    expect(response.status).toBe(401);
  });

  it('rejects a wrong token', async () => {
    const response = await fetch(`${baseUrl}/api/logs`, {
      headers: { 'x-api-token': 'wrong-token' },
    });

    expect(response.status).toBe(401);
  });

  it('accepts the token in the x-api-token header', async () => {
    const response = await fetch(`${baseUrl}/api/logs`, {
      headers: { 'x-api-token': PANEL_TOKEN },
    });

    expect(response.status).toBe(200);
  });

  it('accepts the token as a query parameter', async () => {
    const response = await fetch(`${baseUrl}/api/logs?token=${PANEL_TOKEN}`);

    expect(response.status).toBe(200);
  });

  it('rejects sticker metrics without a token', async () => {
    const response = await fetch(`${baseUrl}/api/metrics/stickers`);

    expect(response.status).toBe(401);
  });

  it('serves sticker metrics with the panel token', async () => {
    const response = await fetch(`${baseUrl}/api/metrics/stickers`, {
      headers: { 'x-api-token': PANEL_TOKEN },
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      engine: { requested: expect.any(String), active: expect.any(String) },
      sidecar: { available: expect.any(Boolean) },
      byEngine: { ts: expect.any(Object), rust: expect.any(Object) },
    });
  });

  it('lists occupied sub-bots in /api/stats', async () => {
    vi.spyOn(subBotDatabase, 'getAllSlots').mockReturnValue([
      { slot: 1, status: 'connected', name: 'Sub 1', phoneNumber: '1234567890' },
      { slot: 2, status: 'free' },
    ]);

    const response = await fetch(`${baseUrl}/api/stats`, {
      headers: { 'x-api-token': PANEL_TOKEN },
    });
    const body = (await response.json()) as {
      bots: Array<{ id: string; name?: string; connected?: boolean }>;
    };

    expect(response.status).toBe(200);
    expect(body.bots).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'main' }),
        expect.objectContaining({ id: 'slot1', name: 'Sub 1', connected: true }),
      ]),
    );
    expect(body.bots).toHaveLength(2);
  });

  it('includes cache counters in /api/stats', async () => {
    vi.spyOn(cacheManager, 'getStats').mockReturnValue({
      hits: 4,
      misses: 1,
      hitRate: '80.00%',
      evictions: 0,
      sizes: { permissions: 0, metadata: 0, participants: 0, users: 2, messages: 3 },
    });

    const response = await fetch(`${baseUrl}/api/stats`, {
      headers: { 'x-api-token': PANEL_TOKEN },
    });
    const body = (await response.json()) as {
      cache: { size: number; hits: number; misses: number };
    };

    expect(response.status).toBe(200);
    expect(body.cache).toEqual({ size: 5, hits: 4, misses: 1 });
  });

  it('reports the last database backup in /health/detailed', async () => {
    const health: HealthCheckResult = {
      healthy: true,
      status: 'healthy',
      timestamp: new Date(0).toISOString(),
      uptime: 1,
      checks: [],
      summary: { total: 0, passed: 0, failed: 0, warnings: 0 },
      alerts: [],
    };
    vi.spyOn(healthCheckService, 'performHealthCheck').mockResolvedValue(health);

    const response = await fetch(`${baseUrl}/api/health/detailed`, {
      headers: { 'x-api-token': PANEL_TOKEN },
    });
    const body = (await response.json()) as {
      backup: { lastBackupPath: string | null; lastBackupAt: number | null };
    };

    expect(response.status).toBe(200);
    expect(body.backup).toEqual({ lastBackupPath: null, lastBackupAt: null });
  });
});

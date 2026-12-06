/**
 * systemRouterAuth.test.ts
 *
 * Integration tests for the system router token gate. Boots the real Express
 * router on an ephemeral port and checks that `/health` stays public while the
 * remaining endpoints fail closed without the panel token.
 *
 * @author **Carlos G**
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import type { Server } from 'http';
import { createSystemRouter } from '../../../src/services/webhook/routers/SystemRouter.js';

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
});

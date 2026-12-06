/**
 * slotRouterAuth.test.ts
 *
 * Integration tests for the slot router token gate. Slot inventory exposes
 * owner names and phone numbers, so both reads and mutations must fail closed
 * without the panel token.
 *
 * @author **Carlos G**
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import type { Server } from 'http';
import { createSlotRouter } from '../../../src/services/webhook/routers/SlotRouter.js';

const PANEL_TOKEN = 'panel-test-token';

let server: Server;
let baseUrl: string;

beforeAll(async () => {
  const app = express();
  app.use('/api/slots', createSlotRouter(PANEL_TOKEN));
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

describe('slot router authentication', () => {
  it('rejects the slot inventory without a token', async () => {
    const response = await fetch(`${baseUrl}/api/slots`);

    expect(response.status).toBe(401);
  });

  it('rejects a single slot without a token', async () => {
    const response = await fetch(`${baseUrl}/api/slots/1`);

    expect(response.status).toBe(401);
  });

  it('rejects slot mutations without a token', async () => {
    const response = await fetch(`${baseUrl}/api/slots/1/reconnect`, { method: 'POST' });

    expect(response.status).toBe(401);
  });

  it('serves the slot inventory with the panel token', async () => {
    const response = await fetch(`${baseUrl}/api/slots`, {
      headers: { 'x-api-token': PANEL_TOKEN },
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toMatchObject({
      maxSlots: expect.any(Number),
      slots: expect.any(Array),
    });
  });
});

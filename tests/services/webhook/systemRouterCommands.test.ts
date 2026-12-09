/**
 * systemRouterCommands.test.ts
 *
 * Pins the dashboard's command table payload. The pipeline exposes an array of
 * `{ command, count, totalTime, avgTime, errors }` entries; an older router
 * iterated it as a Map, which produced numeric names ("/0") and undefined
 * durations. These tests fail if that shape regresses.
 *
 * @author **Carlos G**
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createSystemRouter } from '../../../src/services/webhook/routers/SystemRouter.js';
import { startTestServer, type TestServer } from './serverHarness.js';

const PANEL_TOKEN = 'panel-test-token';
const authorized = { headers: { 'x-api-token': PANEL_TOKEN } };

const metrics = [
  { command: 'menu', count: 3, totalTime: 300, avgTime: 100, errors: 0 },
  { command: 'profile', count: 1, totalTime: 250, avgTime: 250, errors: 1 },
];

interface CommandRow {
  name: string;
  count: number;
  totalTime: number;
  avgTime: number;
  errors: number;
}

interface CommandMetricsBody {
  commands: CommandRow[];
  topCommands: CommandRow[];
  totalCommands: number;
  totalErrors: number;
  stats: Record<string, number> | null;
}

let server: TestServer;

beforeAll(async () => {
  server = await startTestServer('/api', createSystemRouter(PANEL_TOKEN));
  (global as { client?: unknown }).client = {
    getStats: () => ({
      messagesReceived: 10,
      messagesProcessed: 9,
      commandsExecuted: 4,
      errorsCount: 1,
      spamBlocked: 0,
      avgProcessingTime: 12,
      commandMetrics: metrics,
    }),
  };
});

afterAll(async () => {
  delete (global as { client?: unknown }).client;
  await server.close();
});

afterEach(() => {
  (global as { client?: unknown }).client = {
    getStats: () => ({
      messagesReceived: 10,
      messagesProcessed: 9,
      commandsExecuted: 4,
      errorsCount: 1,
      spamBlocked: 0,
      avgProcessingTime: 12,
      commandMetrics: metrics,
    }),
  };
});

describe('GET /api/commands/metrics', () => {
  it('requires the panel token', async () => {
    const response = await fetch(`${server.baseUrl}/api/commands/metrics`);

    expect(response.status).toBe(401);
  });

  it('returns command names and real timings, sorted by executions', async () => {
    const response = await fetch(`${server.baseUrl}/api/commands/metrics`, authorized);
    const body = (await response.json()) as CommandMetricsBody;

    expect(response.status).toBe(200);
    expect(body.commands).toEqual([
      { name: 'menu', count: 3, totalTime: 300, avgTime: 100, errors: 0 },
      { name: 'profile', count: 1, totalTime: 250, avgTime: 250, errors: 1 },
    ]);
    expect(body.topCommands).toHaveLength(2);
    expect(body.totalCommands).toBe(4);
    expect(body.totalErrors).toBe(1);
    expect(body.commands.map(c => c.name)).not.toContain('0');
  });

  it('returns empty aggregates instead of throwing without a client', async () => {
    delete (global as { client?: unknown }).client;

    const response = await fetch(`${server.baseUrl}/api/commands/metrics`, authorized);
    const body = (await response.json()) as CommandMetricsBody;

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ commands: [], topCommands: [], totalCommands: 0 });
    expect(body.stats).toBeNull();
  });
});

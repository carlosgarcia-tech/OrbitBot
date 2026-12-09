/**
 * moderationRouter.test.ts
 *
 * Bans, mutes and the moderation log contain user JIDs and reasons, so the
 * route is both token-gated and capped. These tests cover the gate, the 501
 * branch, the filtering/capping logic and the clamped pagination window.
 *
 * @author **Carlos G**
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createModerationRouter } from '../../../src/services/webhook/routers/ModerationRouter.js';
import { serviceManager } from '../../../src/services/system/Servicemanager.js';
import { startTestServer, type TestServer } from './serverHarness.js';

const PANEL_TOKEN = 'panel-test-token';

const { dbMock } = vi.hoisted(() => ({
  dbMock: {
    getAll: vi.fn(),
    getPaginated: vi.fn(),
  },
}));

vi.mock('../../../src/services/system/Servicemanager.js', () => ({
  serviceManager: { db: dbMock },
}));

let server: TestServer;

beforeAll(async () => {
  server = await startTestServer('/api/moderation', createModerationRouter(PANEL_TOKEN));
});

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(serviceManager, { db: dbMock });
  dbMock.getPaginated.mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    limit: 50,
    totalPages: 0,
    hasNext: false,
    hasPrev: false,
  });
});

const authorized = { headers: { 'x-api-token': PANEL_TOKEN } };

describe('moderation router authentication', () => {
  it.each(['/bans', '/mutes', '/actions'])('rejects %s without a token', async path => {
    const response = await fetch(`${server.baseUrl}/api/moderation${path}`);

    expect(response.status).toBe(401);
  });

  it('rejects every route when the database is unavailable', async () => {
    Object.assign(serviceManager, { db: undefined });

    const response = await fetch(`${server.baseUrl}/api/moderation/bans`, authorized);

    expect(response.status).toBe(501);
    await expect(response.json()).resolves.toEqual({ error: 'Database not available' });
  });
});

describe('GET /api/moderation/bans', () => {
  it('reports the total but caps the list at 100 entries', async () => {
    const bans = Array.from({ length: 150 }, (_, index) => ({
      userId: `user${index}@s.whatsapp.net`,
      userName: `User ${index}`,
      reason: 'spam',
      timestamp: 1_700_000_000_000 + index,
    }));
    dbMock.getAll.mockResolvedValue(bans);

    const response = await fetch(`${server.baseUrl}/api/moderation/bans`, authorized);
    const body = (await response.json()) as { total: number; bans: typeof bans };

    expect(response.status).toBe(200);
    expect(dbMock.getAll).toHaveBeenCalledWith('bans');
    expect(body.total).toBe(150);
    expect(body.bans).toHaveLength(100);
    expect(body.bans[0]).toEqual(bans[0]);
  });

  it('returns 500 when the query fails', async () => {
    dbMock.getAll.mockRejectedValue(new Error('locked'));

    const response = await fetch(`${server.baseUrl}/api/moderation/bans`, authorized);

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: 'Error: locked' });
  });
});

describe('GET /api/moderation/mutes', () => {
  it('counts only active mutes and never returns expired ones', async () => {
    dbMock.getAll.mockResolvedValue([
      { userId: 'still-muted@s.whatsapp.net', userName: 'Muted', expiresAt: Date.now() + 60_000 },
      { userId: 'expired@s.whatsapp.net', userName: 'Expired', expiresAt: Date.now() - 1 },
    ]);

    const response = await fetch(`${server.baseUrl}/api/moderation/mutes`, authorized);
    const body = (await response.json()) as {
      total: number;
      active: number;
      mutes: Array<{ userId: string }>;
    };

    expect(response.status).toBe(200);
    expect(body.total).toBe(2);
    expect(body.active).toBe(1);
    expect(body.mutes).toEqual([expect.objectContaining({ userId: 'still-muted@s.whatsapp.net' })]);
  });
});

describe('GET /api/moderation/actions', () => {
  it.each([
    ['500', 100],
    ['25', 25],
    ['0', 1],
    ['-5', 1],
    ['abc', 50],
  ])('clamps ?limit=%s to %i', async (query, expected) => {
    const response = await fetch(
      `${server.baseUrl}/api/moderation/actions?limit=${query}`,
      authorized,
    );

    expect(response.status).toBe(200);
    expect(dbMock.getPaginated).toHaveBeenCalledWith('moderation_logs', {
      page: 1,
      limit: expected,
      sortBy: 'timestamp',
      sortOrder: 'desc',
    });
  });

  it('defaults to 50 entries when no limit is sent', async () => {
    await fetch(`${server.baseUrl}/api/moderation/actions`, authorized);

    expect(dbMock.getPaginated).toHaveBeenCalledWith(
      'moderation_logs',
      expect.objectContaining({ limit: 50 }),
    );
  });

  it('returns the total and the page items', async () => {
    const items = [{ id: 1, action: 'ban', timestamp: 1 }];
    dbMock.getPaginated.mockResolvedValue({
      items,
      total: 1,
      page: 1,
      limit: 50,
      totalPages: 1,
      hasNext: false,
      hasPrev: false,
    });

    const response = await fetch(`${server.baseUrl}/api/moderation/actions`, authorized);

    await expect(response.json()).resolves.toEqual({ total: 1, actions: items });
  });
});

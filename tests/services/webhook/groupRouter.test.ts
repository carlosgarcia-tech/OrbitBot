/**
 * groupRouter.test.ts
 *
 * The group router is the panel's read path for JIDs, member-facing settings
 * and counters. These tests cover the token gate, the 501/404/500 branches and
 * the exact payload the dashboard receives.
 *
 * @author **Carlos G**
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGroupRouter } from '../../../src/services/webhook/routers/GroupRouter.js';
import { serviceManager } from '../../../src/services/system/Servicemanager.js';
import { createMockGroup } from '../../mocks/mocks.js';
import { startTestServer, type TestServer } from './serverHarness.js';

const PANEL_TOKEN = 'panel-test-token';

const { groupServiceMock } = vi.hoisted(() => ({
  groupServiceMock: {
    getAllGroups: vi.fn(),
    getGroup: vi.fn(),
  },
}));

vi.mock('../../../src/services/system/Servicemanager.js', () => ({
  serviceManager: { groupService: groupServiceMock },
}));

let server: TestServer;

beforeAll(async () => {
  server = await startTestServer('/api/groups', createGroupRouter(PANEL_TOKEN));
});

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(serviceManager, { groupService: groupServiceMock });
});

const authorized = { headers: { 'x-api-token': PANEL_TOKEN } };

describe('group router authentication', () => {
  it('rejects list and detail requests without a token', async () => {
    await expect(fetch(`${server.baseUrl}/api/groups`)).resolves.toMatchObject({ status: 401 });
    await expect(fetch(`${server.baseUrl}/api/groups/group@g.us`)).resolves.toMatchObject({
      status: 401,
    });
  });

  it('rejects a wrong token', async () => {
    const response = await fetch(`${server.baseUrl}/api/groups`, {
      headers: { 'x-api-token': 'wrong-token' },
    });

    expect(response.status).toBe(401);
  });
});

describe('GET /api/groups', () => {
  it('returns the total, the active count and only the dashboard fields', async () => {
    groupServiceMock.getAllGroups.mockResolvedValue([
      createMockGroup({
        jid: 'active@g.us',
        name: 'Active',
        isActive: true,
        onlyAdmin: true,
        welcome: { enabled: true },
        antiLink: { enabled: true, allowedDomains: [] },
        stats: { totalMessages: 10, totalCommands: 4 },
      }),
      createMockGroup({ jid: 'idle@g.us', name: 'Idle', isActive: false }),
    ]);

    const response = await fetch(`${server.baseUrl}/api/groups`, authorized);
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      total: 2,
      active: 1,
      groups: [
        {
          jid: 'active@g.us',
          name: 'Active',
          isActive: true,
          onlyAdmin: true,
          welcome: true,
          goodbye: false,
          antiLink: true,
          antiSpam: false,
          stats: { totalMessages: 10, totalCommands: 4 },
        },
        {
          jid: 'idle@g.us',
          name: 'Idle',
          isActive: false,
          onlyAdmin: false,
          welcome: false,
          goodbye: false,
          antiLink: false,
          antiSpam: false,
          stats: { totalMessages: 0, totalCommands: 0 },
        },
      ],
    });
  });

  it('returns 501 when the group service is not available', async () => {
    Object.assign(serviceManager, { groupService: undefined });

    const response = await fetch(`${server.baseUrl}/api/groups`, authorized);

    expect(response.status).toBe(501);
    await expect(response.json()).resolves.toEqual({ error: 'Service not available' });
  });

  it('returns 500 with the error text when the service fails', async () => {
    groupServiceMock.getAllGroups.mockRejectedValue(new Error('db down'));

    const response = await fetch(`${server.baseUrl}/api/groups`, authorized);

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: 'Error: db down' });
  });
});

describe('GET /api/groups/:jid', () => {
  it('returns the full group settings', async () => {
    const group = createMockGroup({ jid: 'group@g.us', name: 'Group' });
    groupServiceMock.getGroup.mockResolvedValue(group);

    const response = await fetch(
      `${server.baseUrl}/api/groups/${encodeURIComponent('group@g.us')}`,
      authorized,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual(group);
    expect(groupServiceMock.getGroup).toHaveBeenCalledWith('group@g.us');
  });

  it('returns 404 when the group is unknown', async () => {
    groupServiceMock.getGroup.mockResolvedValue(null);

    const response = await fetch(
      `${server.baseUrl}/api/groups/${encodeURIComponent('missing@g.us')}`,
      authorized,
    );

    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toEqual({ error: 'Group not found' });
  });
});

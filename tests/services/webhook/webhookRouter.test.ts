/**
 * webhookRouter.test.ts
 *
 * This router creates, inspects and cancels SubBots, so its token check is the
 * difference between a panel endpoint and an open door. The tests cover the
 * fail-closed gate, input validation, the service contract and the fact that
 * the status response exposes only the fields the panel needs.
 *
 * @author **Carlos G**
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createWebhookRouter } from '../../../src/services/webhook/routers/WebhookRouter.js';
import { startTestServer, type TestServer } from './serverHarness.js';

const PANEL_TOKEN = 'panel-test-token';

const { webhookMock } = vi.hoisted(() => ({
  webhookMock: {
    handleSubBotRequest: vi.fn(),
    getStatus: vi.fn(),
    cancelRequest: vi.fn(),
  },
}));

vi.mock('../../../src/services/webhook/WebhookService.js', () => ({
  webhookService: webhookMock,
}));

vi.mock('../../../src/utils/logger.js', () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

let server: TestServer;

beforeAll(async () => {
  server = await startTestServer('/api/webhook', createWebhookRouter(PANEL_TOKEN));
});

afterAll(async () => {
  await server.close();
});

beforeEach(() => {
  vi.clearAllMocks();
  webhookMock.handleSubBotRequest.mockResolvedValue({ success: true, requestToken: 'req-1' });
  webhookMock.getStatus.mockReturnValue(null);
  webhookMock.cancelRequest.mockResolvedValue(false);
});

const authorized = {
  'x-bot-webhook-token': PANEL_TOKEN,
  'content-type': 'application/json',
};

const postRequest = (body: unknown, headers: Record<string, string> = authorized) =>
  fetch(`${server.baseUrl}/api/webhook/request`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

describe('webhook router authentication', () => {
  it('rejects requests without the webhook token', async () => {
    const response = await postRequest(
      { requestToken: 'req-1', phoneNumber: '+5215512345678' },
      { 'content-type': 'application/json' },
    );

    expect(response.status).toBe(401);
    expect(webhookMock.handleSubBotRequest).not.toHaveBeenCalled();
  });

  it('rejects a wrong token', async () => {
    const response = await postRequest(
      { requestToken: 'req-1', phoneNumber: '+5215512345678' },
      { 'x-bot-webhook-token': 'wrong', 'content-type': 'application/json' },
    );

    expect(response.status).toBe(401);
  });

  it('fails closed when the server has no webhook token configured', async () => {
    const unconfigured = await startTestServer('/api/webhook', createWebhookRouter(''));
    try {
      const response = await fetch(`${unconfigured.baseUrl}/api/webhook/request`, {
        method: 'POST',
        headers: {
          'x-bot-webhook-token': '',
          'content-type': 'application/json',
        },
        body: JSON.stringify({ requestToken: 'req-1', phoneNumber: '+5215512345678' }),
      });

      expect(response.status).toBe(401);
      expect(webhookMock.handleSubBotRequest).not.toHaveBeenCalled();
    } finally {
      await unconfigured.close();
    }
  });
});

describe('POST /api/webhook/request', () => {
  it('rejects a payload without requestToken or phoneNumber', async () => {
    const response = await postRequest({ requestToken: 'req-1' });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      success: false,
      message: 'Missing requestToken or phoneNumber',
    });
    expect(webhookMock.handleSubBotRequest).not.toHaveBeenCalled();
  });

  it('forwards only the known fields plus the callback URL', async () => {
    const response = await postRequest({
      requestToken: 'req-1',
      phoneNumber: '+5215512345678',
      subbotName: 'Support',
      ownerName: 'Carlos',
      ownerJid: 'ignored@s.whatsapp.net',
      callbackUrl: 'https://panel.example/cb',
    });

    expect(response.status).toBe(200);
    expect(webhookMock.handleSubBotRequest).toHaveBeenCalledWith(
      {
        requestToken: 'req-1',
        phoneNumber: '+5215512345678',
        subbotName: 'Support',
        ownerName: 'Carlos',
      },
      'https://panel.example/cb',
    );
  });

  it('passes a service rejection through as 400', async () => {
    webhookMock.handleSubBotRequest.mockResolvedValue({
      success: false,
      message: 'All slots are busy',
    });

    const response = await postRequest({ requestToken: 'req-1', phoneNumber: '+5215512345678' });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      success: false,
      message: 'All slots are busy',
    });
  });

  it('hides internal errors behind a generic 500', async () => {
    webhookMock.handleSubBotRequest.mockRejectedValue(new Error('database password=secret'));

    const response = await postRequest({ requestToken: 'req-1', phoneNumber: '+5215512345678' });

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({
      success: false,
      message: 'Internal server error',
    });
  });
});

describe('GET /api/webhook/status/:requestToken', () => {
  it('requires the token', async () => {
    const response = await fetch(`${server.baseUrl}/api/webhook/status/req-1`);

    expect(response.status).toBe(401);
  });

  it('returns 404 for an unknown request', async () => {
    const response = await fetch(`${server.baseUrl}/api/webhook/status/req-1`, {
      headers: authorized,
    });

    expect(response.status).toBe(404);
  });

  it('exposes only the panel fields, not the stored record', async () => {
    webhookMock.getStatus.mockReturnValue({
      requestToken: 'req-1',
      status: 'ready',
      phoneNumber: '+5215512345678',
      subbotName: 'Support',
      ownerName: 'Carlos',
      ownerJid: 'owner@s.whatsapp.net',
      createdAt: 1,
      expiresAt: 2,
      pairingCode: 'ABCD-EFGH',
      slot: 3,
      subbotId: 'sub-3',
    });

    const response = await fetch(`${server.baseUrl}/api/webhook/status/req-1`, {
      headers: authorized,
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      success: true,
      status: {
        requestToken: 'req-1',
        status: 'ready',
        phoneNumber: '+5215512345678',
        pairingCode: 'ABCD-EFGH',
        slot: 3,
        expiresAt: 2,
      },
    });
  });
});

describe('POST /api/webhook/cancel/:requestToken', () => {
  it('requires the token', async () => {
    const response = await fetch(`${server.baseUrl}/api/webhook/cancel/req-1`, { method: 'POST' });

    expect(response.status).toBe(401);
  });

  it('returns 404 when there is nothing to cancel', async () => {
    const response = await fetch(`${server.baseUrl}/api/webhook/cancel/req-1`, {
      method: 'POST',
      headers: authorized,
    });

    expect(response.status).toBe(404);
  });

  it('confirms the cancellation', async () => {
    webhookMock.cancelRequest.mockResolvedValue(true);

    const response = await fetch(`${server.baseUrl}/api/webhook/cancel/req-1`, {
      method: 'POST',
      headers: authorized,
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      success: true,
      message: 'Request cancelled',
    });
    expect(webhookMock.cancelRequest).toHaveBeenCalledWith('req-1');
  });
});

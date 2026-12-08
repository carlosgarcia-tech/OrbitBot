/**
 * OwnerNotifier.test.ts
 *
 * Reports used to be delivered to a hardcoded LID when no owner was configured.
 * These tests pin the explicit resolution order and the delivery payload.
 *
 * @author **Carlos G**
 */

import { describe, expect, it, vi } from 'vitest';
import type { MessageContext } from '@/types/index.js';
import type { Report } from '@/services/system/ReportService.js';
import {
  notifyOwnerOfReport,
  resolveOwnerTarget,
  sendReportMessage,
} from '../../../src/services/system/OwnerNotifier.js';

describe('resolveOwnerTarget', () => {
  it('prefers the explicit OWNER_JID and trims it', () => {
    expect(resolveOwnerTarget(' owner@s.whatsapp.net ', ['first@s.whatsapp.net'])).toBe(
      'owner@s.whatsapp.net',
    );
  });

  it('falls back to the first non-empty owner', () => {
    expect(
      resolveOwnerTarget(undefined, ['', ' first@s.whatsapp.net', 'second@s.whatsapp.net']),
    ).toBe('first@s.whatsapp.net');
  });

  it('returns null when no owner is configured', () => {
    expect(resolveOwnerTarget('', [])).toBeNull();
    expect(resolveOwnerTarget(undefined, ['  '])).toBeNull();
  });
});

describe('sendReportMessage', () => {
  it('sends the text to the target and mentions the sender', async () => {
    const sock = { sendMessage: vi.fn().mockResolvedValue(undefined) };

    await sendReportMessage({
      sock: sock as unknown as MessageContext['sock'],
      target: 'owner@s.whatsapp.net',
      text: 'formatted report',
      senderJid: 'author@s.whatsapp.net',
    });

    expect(sock.sendMessage).toHaveBeenCalledWith('owner@s.whatsapp.net', {
      text: 'formatted report',
      mentions: ['author@s.whatsapp.net'],
    });
  });
});

describe('notifyOwnerOfReport', () => {
  it('does not send when the resolver finds no owner', async () => {
    const sock = { sendMessage: vi.fn() };
    const ctx = { sock, sender: { jid: 'author@s.whatsapp.net' } } as unknown as MessageContext;

    const delivered = await notifyOwnerOfReport(ctx, {} as Report, () => null);

    expect(delivered).toBe(false);
    expect(sock.sendMessage).not.toHaveBeenCalled();
  });
});

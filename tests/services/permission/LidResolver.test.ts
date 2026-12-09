/**
 * LidResolver.test.ts
 *
 * A LID JID hides the phone number. Resolving it is what lets an owner, an
 * admin and a participant be recognised when WhatsApp sends the LID form, so
 * these tests pin the cache, the failure modes (all of them fail closed) and
 * invalidation.
 *
 * @author **Carlos G**
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WASocket } from 'baileys';
import { LidResolver } from '../../../src/services/permission/LidResolver.js';

vi.mock('../../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const LID = '999000111222333@lid';
const PHONE_JID = '5215512345678:12@s.whatsapp.net';

type OnWhatsApp = (jid: string) => Promise<Array<{ jid?: string }>>;

const makeSocket = (onWhatsApp?: OnWhatsApp): WASocket =>
  (onWhatsApp ? { onWhatsApp } : {}) as unknown as WASocket;

describe('LidResolver.resolve', () => {
  beforeEach(() => {
    LidResolver.clearCache();
  });

  it('resolves the phone number from onWhatsApp and caches it', async () => {
    const onWhatsApp = vi.fn().mockResolvedValue([{ jid: PHONE_JID }]);
    const sock = makeSocket(onWhatsApp);

    await expect(LidResolver.resolve(sock, LID)).resolves.toBe('5215512345678');
    // Second call must not hit the network again.
    await expect(LidResolver.resolve(makeSocket(), LID)).resolves.toBe('5215512345678');
    expect(onWhatsApp).toHaveBeenCalledTimes(1);
  });

  it('returns null when the socket cannot resolve LIDs', async () => {
    await expect(LidResolver.resolve(makeSocket(), LID)).resolves.toBeNull();
  });

  it('returns null when WhatsApp knows no phone for the LID', async () => {
    const sock = makeSocket(vi.fn().mockResolvedValue([]));

    await expect(LidResolver.resolve(sock, LID)).resolves.toBeNull();
  });

  it('returns null instead of throwing when onWhatsApp rejects', async () => {
    const sock = makeSocket(vi.fn().mockRejectedValue(new Error('boom')));

    await expect(LidResolver.resolve(sock, LID)).resolves.toBeNull();
  });

  it('does not cache a failed resolution', async () => {
    const onWhatsApp = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ jid: PHONE_JID }]);
    const sock = makeSocket(onWhatsApp);

    await expect(LidResolver.resolve(sock, LID)).resolves.toBeNull();
    await expect(LidResolver.resolve(sock, LID)).resolves.toBe('5215512345678');
    expect(onWhatsApp).toHaveBeenCalledTimes(2);
  });

  it('invalidate forces the next call to resolve again', async () => {
    const onWhatsApp = vi.fn().mockResolvedValue([{ jid: PHONE_JID }]);
    const sock = makeSocket(onWhatsApp);

    await LidResolver.resolve(sock, LID);
    LidResolver.invalidate(LID);
    await LidResolver.resolve(sock, LID);

    expect(onWhatsApp).toHaveBeenCalledTimes(2);
  });

  it('clearCache drops every cached LID', async () => {
    const onWhatsApp = vi.fn().mockResolvedValue([{ jid: PHONE_JID }]);
    const sock = makeSocket(onWhatsApp);

    await LidResolver.resolve(sock, LID);
    LidResolver.clearCache();
    await LidResolver.resolve(sock, LID);

    expect(onWhatsApp).toHaveBeenCalledTimes(2);
  });
});

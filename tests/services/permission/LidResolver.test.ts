/**
 * LidResolver.test.ts
 *
 * A LID JID hides the phone number. Resolving it is what lets an owner, an
 * admin and a participant be recognised when WhatsApp sends the LID form, so
 * these tests pin the lookup order (contact cache first, then Baileys' LID
 * store), the cache, and the failure modes, which all fail closed.
 *
 * @author **Carlos G**
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WASocket } from 'baileys';

const { getPhone, linkPhone } = vi.hoisted(() => ({
  getPhone: vi.fn(),
  linkPhone: vi.fn(),
}));

vi.mock('@/utils/ContactsCache.js', () => ({
  contactsCache: { getPhone, linkPhone },
}));

vi.mock('@/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { LidResolver } from '../../../src/services/permission/LidResolver.js';

const LID = '999000111222333@lid';
const PHONE = '5215512345678';
const PHONE_JID = `${PHONE}:12@s.whatsapp.net`;

type GetPN = (lid: string) => Promise<string | null>;

const makeSocket = (getPNForLID?: GetPN): WASocket =>
  (getPNForLID ? { signalRepository: { lidMapping: { getPNForLID } } } : {}) as unknown as WASocket;

describe('LidResolver.resolve', () => {
  beforeEach(() => {
    LidResolver.clearCache();
    getPhone.mockReset().mockReturnValue(undefined);
    linkPhone.mockReset();
  });

  it('resolves from the contact cache without touching the LID store', async () => {
    getPhone.mockReturnValue(PHONE);
    const getPNForLID = vi.fn();

    await expect(LidResolver.resolve(makeSocket(getPNForLID), LID)).resolves.toBe(PHONE);
    expect(getPNForLID).not.toHaveBeenCalled();
  });

  it('resolves from the LID store, caches it and feeds the contact cache', async () => {
    const getPNForLID = vi.fn().mockResolvedValue(PHONE_JID);

    await expect(LidResolver.resolve(makeSocket(getPNForLID), LID)).resolves.toBe(PHONE);
    expect(linkPhone).toHaveBeenCalledWith(LID, PHONE_JID);

    // Second call must come from the resolver cache, not the store.
    await expect(LidResolver.resolve(makeSocket(), LID)).resolves.toBe(PHONE);
    expect(getPNForLID).toHaveBeenCalledTimes(1);
  });

  it('returns null when the socket has no LID store', async () => {
    await expect(LidResolver.resolve(makeSocket(), LID)).resolves.toBeNull();
  });

  it('returns null when the store knows no phone for the LID', async () => {
    const getPNForLID = vi.fn().mockResolvedValue(null);

    await expect(LidResolver.resolve(makeSocket(getPNForLID), LID)).resolves.toBeNull();
  });

  it('returns null instead of throwing when the store rejects', async () => {
    const getPNForLID = vi.fn().mockRejectedValue(new Error('boom'));

    await expect(LidResolver.resolve(makeSocket(getPNForLID), LID)).resolves.toBeNull();
  });

  it('does not cache a failed resolution', async () => {
    const getPNForLID = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(PHONE_JID);

    await expect(LidResolver.resolve(makeSocket(getPNForLID), LID)).resolves.toBeNull();
    await expect(LidResolver.resolve(makeSocket(getPNForLID), LID)).resolves.toBe(PHONE);
    expect(getPNForLID).toHaveBeenCalledTimes(2);
  });

  it('invalidate forces the next call to resolve again', async () => {
    const getPNForLID = vi.fn().mockResolvedValue(PHONE_JID);
    const sock = makeSocket(getPNForLID);

    await LidResolver.resolve(sock, LID);
    LidResolver.invalidate(LID);
    await LidResolver.resolve(sock, LID);

    expect(getPNForLID).toHaveBeenCalledTimes(2);
  });

  it('clearCache drops every cached LID', async () => {
    const getPNForLID = vi.fn().mockResolvedValue(PHONE_JID);
    const sock = makeSocket(getPNForLID);

    await LidResolver.resolve(sock, LID);
    LidResolver.clearCache();
    await LidResolver.resolve(sock, LID);

    expect(getPNForLID).toHaveBeenCalledTimes(2);
  });
});

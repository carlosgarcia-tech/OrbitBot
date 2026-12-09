/**
 * BotPermissionChecker.test.ts
 *
 * The bot's own admin status decides whether it can delete, mute or promote.
 * These tests pin every way the bot is matched in a group and, importantly,
 * that "someone else is admin" is never mistaken for "the bot is admin".
 *
 * @author **Carlos G**
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { logError } from '../../../src/utils/logger.js';
import { BotPermissionChecker } from '../../../src/services/permission/BotPermissionChecker.js';
import { GroupMetadataCache } from '../../../src/services/permission/GroupMetadataCache.js';
import { makeMetadata, makeParticipant, makeSocket } from './helpers.js';

vi.mock('../../../src/utils/logger.js', () => ({
  logError: vi.fn(),
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const GROUP_JID = '120363000000000000@g.us';
const BOT_JID = '5215599999999:4@s.whatsapp.net';
const BOT_PHONE = '5215599999999';

describe('BotPermissionChecker.getPermissions', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    fetchSpy = vi.spyOn(GroupMetadataCache, 'fetch');
  });

  it('reports admin when the bot participant is admin', async () => {
    fetchSpy.mockResolvedValue(makeMetadata([makeParticipant(BOT_JID, 'admin')]));

    await expect(
      BotPermissionChecker.getPermissions(makeSocket({ user: { id: BOT_JID } }), GROUP_JID),
    ).resolves.toEqual({ isAdmin: true, isSuperAdmin: false });
  });

  it('reports superadmin when the bot participant is superadmin', async () => {
    fetchSpy.mockResolvedValue(
      makeMetadata([makeParticipant(`${BOT_PHONE}@s.whatsapp.net`, 'superadmin')]),
    );

    await expect(
      BotPermissionChecker.getPermissions(makeSocket({ user: { id: BOT_JID } }), GROUP_JID),
    ).resolves.toEqual({ isAdmin: true, isSuperAdmin: true });
  });

  it('matches the bot by LID when WhatsApp lists it that way', async () => {
    fetchSpy.mockResolvedValue(makeMetadata([makeParticipant('555000111222333@lid', 'admin')]));

    await expect(
      BotPermissionChecker.getPermissions(
        makeSocket({ user: { id: '999888777@lid', lid: '555000111222333@lid' } }),
        GROUP_JID,
      ),
    ).resolves.toEqual({ isAdmin: true, isSuperAdmin: false });
  });

  it('does not treat another admin as the bot (regression)', async () => {
    fetchSpy.mockResolvedValue(
      makeMetadata([makeParticipant('5215511122222@s.whatsapp.net', 'superadmin')]),
    );

    await expect(
      BotPermissionChecker.getPermissions(makeSocket({ user: { id: BOT_JID } }), GROUP_JID),
    ).resolves.toEqual({ isAdmin: false, isSuperAdmin: false });
  });

  it('refetches when the cached metadata has no participants', async () => {
    const invalidateSpy = vi.spyOn(GroupMetadataCache, 'invalidate');
    const groupMetadata = vi
      .fn()
      .mockResolvedValue(makeMetadata([makeParticipant(BOT_JID, 'admin')]));
    fetchSpy.mockResolvedValue(makeMetadata([]));

    await expect(
      BotPermissionChecker.getPermissions(
        makeSocket({ user: { id: BOT_JID }, groupMetadata }),
        GROUP_JID,
      ),
    ).resolves.toEqual({ isAdmin: true, isSuperAdmin: false });
    expect(invalidateSpy).toHaveBeenCalledWith(GROUP_JID);
    expect(groupMetadata).toHaveBeenCalledWith(GROUP_JID);
  });

  it('returns no permissions when the socket has no user id', async () => {
    fetchSpy.mockResolvedValue(makeMetadata([makeParticipant(BOT_JID, 'admin')]));

    await expect(BotPermissionChecker.getPermissions(makeSocket(), GROUP_JID)).resolves.toEqual({
      isAdmin: false,
      isSuperAdmin: false,
    });
  });

  it('fails closed and logs when the group metadata cannot be read', async () => {
    fetchSpy.mockRejectedValue(new Error('socket closed'));

    await expect(
      BotPermissionChecker.getPermissions(makeSocket({ user: { id: BOT_JID } }), GROUP_JID),
    ).resolves.toEqual({ isAdmin: false, isSuperAdmin: false });
    expect(logError).toHaveBeenCalled();
  });
});

describe('BotPermissionChecker.canModerate', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('is true only when the bot itself is admin', async () => {
    vi.spyOn(GroupMetadataCache, 'fetch').mockResolvedValue(
      makeMetadata([makeParticipant(BOT_JID, 'admin')]),
    );
    await expect(
      BotPermissionChecker.canModerate(makeSocket({ user: { id: BOT_JID } }), GROUP_JID),
    ).resolves.toBe(true);
  });

  it('is false for a bot that is only a participant', async () => {
    vi.spyOn(GroupMetadataCache, 'fetch').mockResolvedValue(
      makeMetadata([makeParticipant(BOT_JID)]),
    );
    await expect(
      BotPermissionChecker.canModerate(makeSocket({ user: { id: BOT_JID } }), GROUP_JID),
    ).resolves.toBe(false);
  });
});

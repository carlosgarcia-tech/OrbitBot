/**
 * UserPermissionChecker.test.ts
 *
 * These checks decide who is an owner or a group admin, which is the gate in
 * front of every privileged command. They are tested here in isolation, with
 * the owner list and the group metadata under control, instead of only through
 * an end-to-end flow.
 *
 * @author **Carlos G**
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../../src/config/index.js';
import { GroupMetadataCache } from '../../../src/services/permission/GroupMetadataCache.js';
import { LidResolver } from '../../../src/services/permission/LidResolver.js';
import { UserPermissionChecker } from '../../../src/services/permission/UserPermissionChecker.js';
import { makeMetadata, makeParticipant, makeSocket } from './helpers.js';

const OWNER_PHONE = '5215512345678';
const OWNER_JID = `${OWNER_PHONE}@s.whatsapp.net`;
const OWNER_LID = '999000111222333@lid';
const GROUP_JID = '120363000000000000@g.us';

describe('UserPermissionChecker', () => {
  const originalOwners = [...config.owners];
  let fetchSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    config.owners = [OWNER_JID, OWNER_LID];
    fetchSpy = vi.spyOn(GroupMetadataCache, 'fetch');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    config.owners = originalOwners;
    LidResolver.clearCache();
  });

  describe('isOwner', () => {
    it('matches the owner JID exactly', () => {
      expect(UserPermissionChecker.isOwner(OWNER_JID)).toBe(true);
    });

    it('ignores the WhatsApp device suffix', () => {
      expect(UserPermissionChecker.isOwner(`${OWNER_PHONE}:42@s.whatsapp.net`)).toBe(true);
    });

    it('matches an owner configured as a plain phone number', () => {
      config.owners = [OWNER_PHONE];

      expect(UserPermissionChecker.isOwner(OWNER_JID)).toBe(true);
    });

    it('matches a LID owner', () => {
      expect(UserPermissionChecker.isOwner(OWNER_LID)).toBe(true);
    });

    it('rejects anyone who is not configured as owner', () => {
      expect(UserPermissionChecker.isOwner('5215500000000@s.whatsapp.net')).toBe(false);
      expect(UserPermissionChecker.isOwner('')).toBe(false);
    });
  });

  describe('isOwnerAsync', () => {
    it('resolves a LID sender to a phone and compares it with the owners', async () => {
      vi.spyOn(LidResolver, 'resolve').mockResolvedValue(OWNER_PHONE);

      await expect(UserPermissionChecker.isOwnerAsync(makeSocket(), OWNER_LID)).resolves.toBe(true);
    });

    it('rejects a LID sender that resolves to a different phone', async () => {
      config.owners = [OWNER_JID];
      vi.spyOn(LidResolver, 'resolve').mockResolvedValue('5215500000000');

      await expect(UserPermissionChecker.isOwnerAsync(makeSocket(), OWNER_LID)).resolves.toBe(
        false,
      );
    });

    it('matches a phone owner written without the Mexican mobile prefix', async () => {
      config.owners = ['529516526675'];
      const jid = '5219516526675@s.whatsapp.net';

      await expect(UserPermissionChecker.isOwnerAsync(makeSocket(), jid)).resolves.toBe(true);
    });

    it('resolves the owner phone to its LID when no inbound mapping exists', async () => {
      config.owners = [OWNER_JID];
      vi.spyOn(LidResolver, 'resolve').mockResolvedValue(null);
      const getLIDForPN = vi.fn(async (jid: string) =>
        jid.startsWith(OWNER_PHONE) ? OWNER_LID : null,
      );
      const sock = makeSocket({ signalRepository: { lidMapping: { getLIDForPN } } });

      await expect(UserPermissionChecker.isOwnerAsync(sock, OWNER_LID)).resolves.toBe(true);
      expect(getLIDForPN).toHaveBeenCalled();
    });

    it('falls back to a LID match when the phone cannot be resolved', async () => {
      vi.spyOn(LidResolver, 'resolve').mockResolvedValue(null);

      await expect(UserPermissionChecker.isOwnerAsync(makeSocket(), OWNER_LID)).resolves.toBe(true);
    });

    it('checks phone owners without calling onWhatsApp', async () => {
      const resolveSpy = vi.spyOn(LidResolver, 'resolve');

      await expect(
        UserPermissionChecker.isOwnerAsync(makeSocket(), `${OWNER_PHONE}:7@s.whatsapp.net`),
      ).resolves.toBe(true);
      expect(resolveSpy).not.toHaveBeenCalled();
    });
  });

  describe('getPermissions', () => {
    it('marks an owner as owner but not admin outside a group', async () => {
      await expect(
        UserPermissionChecker.getPermissions(makeSocket(), undefined, OWNER_JID),
      ).resolves.toEqual({ isOwner: true, isAdmin: false, isSuperAdmin: false });
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('marks an owner as admin and superadmin inside a group without fetching metadata', async () => {
      await expect(
        UserPermissionChecker.getPermissions(makeSocket(), GROUP_JID, OWNER_JID),
      ).resolves.toEqual({ isOwner: true, isAdmin: true, isSuperAdmin: true });
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('returns no permissions for a plain user outside a group', async () => {
      await expect(
        UserPermissionChecker.getPermissions(makeSocket(), undefined, 'user@s.whatsapp.net'),
      ).resolves.toEqual({ isOwner: false, isAdmin: false, isSuperAdmin: false });
    });

    it('returns no permissions when the group metadata is unavailable', async () => {
      fetchSpy.mockResolvedValue(null);

      await expect(
        UserPermissionChecker.getPermissions(makeSocket(), GROUP_JID, 'user@s.whatsapp.net'),
      ).resolves.toEqual({ isOwner: false, isAdmin: false, isSuperAdmin: false });
    });

    it('detects an admin participant by phone', async () => {
      fetchSpy.mockResolvedValue(
        makeMetadata([makeParticipant('5215511122222:3@s.whatsapp.net', 'admin')]),
      );

      await expect(
        UserPermissionChecker.getPermissions(
          makeSocket(),
          GROUP_JID,
          '5215511122222@s.whatsapp.net',
        ),
      ).resolves.toEqual({ isOwner: false, isAdmin: true, isSuperAdmin: false });
    });

    it('detects a superadmin participant by LID', async () => {
      fetchSpy.mockResolvedValue(
        makeMetadata([makeParticipant('777000111222333@lid', 'superadmin')]),
      );

      await expect(
        UserPermissionChecker.getPermissions(makeSocket(), GROUP_JID, '777000111222333@lid'),
      ).resolves.toEqual({ isOwner: false, isAdmin: true, isSuperAdmin: true });
    });

    it('resolves a phone sender against a LID participant', async () => {
      fetchSpy.mockResolvedValue(makeMetadata([makeParticipant('777000111222333@lid', 'admin')]));
      vi.spyOn(LidResolver, 'resolve').mockResolvedValue('5215511122222');

      await expect(
        UserPermissionChecker.getPermissions(
          makeSocket(),
          GROUP_JID,
          '5215511122222@s.whatsapp.net',
        ),
      ).resolves.toEqual({ isOwner: false, isAdmin: true, isSuperAdmin: false });
    });

    it('returns no permissions when the sender is not a participant', async () => {
      fetchSpy.mockResolvedValue(
        makeMetadata([makeParticipant('5215511122222@s.whatsapp.net', 'admin')]),
      );

      await expect(
        UserPermissionChecker.getPermissions(
          makeSocket(),
          GROUP_JID,
          '5215599999999@s.whatsapp.net',
        ),
      ).resolves.toEqual({ isOwner: false, isAdmin: false, isSuperAdmin: false });
    });
  });

  describe('canModerate', () => {
    it('allows owners and admins', async () => {
      fetchSpy.mockResolvedValue(
        makeMetadata([makeParticipant('5215511122222@s.whatsapp.net', 'admin')]),
      );

      await expect(
        UserPermissionChecker.canModerate(makeSocket(), GROUP_JID, OWNER_JID),
      ).resolves.toBe(true);
      await expect(
        UserPermissionChecker.canModerate(makeSocket(), GROUP_JID, '5215511122222@s.whatsapp.net'),
      ).resolves.toBe(true);
    });

    it('rejects a plain participant', async () => {
      fetchSpy.mockResolvedValue(makeMetadata([makeParticipant('5215511122222@s.whatsapp.net')]));

      await expect(
        UserPermissionChecker.canModerate(makeSocket(), GROUP_JID, '5215511122222@s.whatsapp.net'),
      ).resolves.toBe(false);
    });
  });
});

/**
 * UserPermissionChecker.ts
 *
 * OrbitBot services module exposing `UserPermissionChecker`, `UserPermissions`.
 *
 * @author **Carlos G**
 */

import type { WASocket, GroupParticipant } from 'baileys';
import { config } from '@/config/index.js';
import {
  normalizeJid,
  extractPhone,
  normalizePhone,
  phoneVariants,
  isLidJid,
  isSamePhone,
} from './JidService.js';
import { GroupMetadataCache } from './GroupMetadataCache.js';
import { LidResolver } from './LidResolver.js';
import { contactsCache } from '@/utils/ContactsCache.js';

export interface UserPermissions {
  isOwner: boolean;
  isAdmin: boolean;
  isSuperAdmin: boolean;
}

export class UserPermissionChecker {
  /**
   * Owner match that understands LID JIDs and country-specific phone forms.
   *
   * A LID has no phone in its own digits, so the contact cache is asked for the
   * mapped phone. `isSamePhone` then treats `521…` and `52…` as the same
   * Mexican number, which is what `OWNERS` entries usually omit.
   */
  private static matchesOwner(jid: string): boolean {
    const normalizedJid = normalizeJid(jid);
    const phones = new Set<string>([normalizePhone(normalizedJid)]);
    const mappedPhone = contactsCache.getPhone(normalizedJid);
    if (mappedPhone) phones.add(normalizePhone(mappedPhone));

    // Compare the sender's own digits (works when OWNERS lists a LID directly)
    // and the phone behind a LID, so a phone-only OWNERS entry still matches.
    return config.owners.some(owner => {
      const ownerDigits = normalizePhone(owner);
      if (!ownerDigits) return false;
      return [...phones].some(phone => isSamePhone(phone, ownerDigits));
    });
  }

  static isOwner(jid: string): boolean {
    return this.matchesOwner(jid);
  }

  /** True when a phone (in any valid form) belongs to a configured owner. */
  private static ownerMatchesPhone(phone: string): boolean {
    return config.owners.some(owner => isSamePhone(normalizePhone(owner), phone));
  }

  static async isOwnerAsync(sock: WASocket, jid: string): Promise<boolean> {
    if (this.matchesOwner(jid)) return true;

    const normalizedJid = normalizeJid(jid);
    if (!isLidJid(normalizedJid)) return false;

    const resolvedPhone = await LidResolver.resolve(sock, normalizedJid);
    if (resolvedPhone && this.ownerMatchesPhone(resolvedPhone)) {
      contactsCache.linkPhone(normalizedJid, `${resolvedPhone}@s.whatsapp.net`);
      return true;
    }

    // Reverse lookup: resolve each configured owner phone to its LID. This
    // works on the very first message, before any inbound mapping exists, and
    // the result is cached for the next checks.
    const repository = (
      sock as unknown as {
        signalRepository?: {
          lidMapping?: { getLIDForPN?: (pn: string) => Promise<string | null> };
        };
      }
    ).signalRepository;
    const getLIDForPN = repository?.lidMapping?.getLIDForPN;
    if (!getLIDForPN) return false;

    for (const owner of config.owners) {
      for (const variant of phoneVariants(normalizePhone(owner))) {
        try {
          const ownerLid = await getLIDForPN.call(
            repository?.lidMapping,
            `${variant}@s.whatsapp.net`,
          );
          if (ownerLid && normalizeJid(ownerLid) === normalizedJid) {
            contactsCache.linkPhone(normalizedJid, `${variant}@s.whatsapp.net`);
            return true;
          }
        } catch {
          // Try the next shape; a miss on one variant is expected.
        }
      }
    }

    return false;
  }

  private static async findParticipantByPhone(
    sock: WASocket,
    participants: GroupParticipant[],
    phoneNumber: string,
  ): Promise<GroupParticipant | null> {
    for (const p of participants) {
      const candidates = [p.id, p.phoneNumber, p.lid].filter((value): value is string =>
        Boolean(value),
      );
      if (candidates.some(value => isSamePhone(extractPhone(value), phoneNumber))) {
        return p;
      }
      if (isLidJid(p.id)) {
        const resolvedPhone = await LidResolver.resolve(sock, p.id);
        if (resolvedPhone && isSamePhone(resolvedPhone, phoneNumber)) return p;
      }
    }
    return null;
  }

  static async getPermissions(
    sock: WASocket,
    groupJid: string | undefined,
    userJid: string,
  ): Promise<UserPermissions> {
    const isOwner = await this.isOwnerAsync(sock, userJid);

    if (!groupJid) {
      return { isOwner, isAdmin: false, isSuperAdmin: false };
    }

    if (isOwner) {
      return { isOwner: true, isAdmin: true, isSuperAdmin: true };
    }

    const metadata = await GroupMetadataCache.fetch(sock, groupJid);
    if (!metadata) {
      return { isOwner: false, isAdmin: false, isSuperAdmin: false };
    }

    let participant: GroupParticipant | undefined | null;

    if (isLidJid(userJid)) {
      const lidKey = normalizeJid(userJid);
      participant = metadata.participants.find(p =>
        [p.id, p.lid, p.phoneNumber]
          .filter((value): value is string => Boolean(value))
          .some(value => normalizeJid(value) === lidKey),
      );
    } else {
      participant = await this.findParticipantByPhone(
        sock,
        metadata.participants,
        extractPhone(userJid),
      );
    }

    if (!participant) {
      return { isOwner: false, isAdmin: false, isSuperAdmin: false };
    }

    const isAdmin = participant.admin === 'admin' || participant.admin === 'superadmin';

    return {
      isOwner: false,
      isAdmin,
      isSuperAdmin: participant.admin === 'superadmin',
    };
  }

  static async canModerate(sock: WASocket, groupJid: string, userJid: string): Promise<boolean> {
    const permissions = await this.getPermissions(sock, groupJid, userJid);
    return permissions.isOwner || permissions.isAdmin;
  }
}

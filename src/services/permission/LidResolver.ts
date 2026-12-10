/**
 * LidResolver.ts
 *
 * Resolves a WhatsApp LID to its phone number. The mapping is learned from the
 * contact cache (message keys, contact sync, group metadata) first, then from
 * Baileys' own LID store, which is filled from message envelopes and history.
 *
 * `sock.onWhatsApp()` cannot resolve a LID: it expects a phone JID and either
 * returns nothing or pays a slow round-trip, so it is deliberately not used.
 *
 * @author **Carlos G**
 */

import type { WASocket } from 'baileys';
import { extractPhone, normalizeJid } from './JidService.js';
import { contactsCache } from '@/utils/ContactsCache.js';
import { logger } from '@/utils/logger.js';

interface LidPhoneCache {
  get(jid: string): string | undefined;
  set(jid: string, phone: string): void;
  delete(jid: string): void;
  clear(): void;
}

export class LidResolver {
  private static lidPhoneCache: LidPhoneCache = new Map<string, string>();

  static async resolve(sock: WASocket, lidJid: string): Promise<string | null> {
    const normalizedLid = normalizeJid(lidJid);
    const cached = this.lidPhoneCache.get(normalizedLid);
    if (cached) return cached;

    // Contact sync, message keys and group metadata all feed this cache, so a
    // known mapping resolves without any socket work.
    const fromContacts = contactsCache.getPhone(normalizedLid);
    if (fromContacts) {
      this.lidPhoneCache.set(normalizedLid, fromContacts);
      return fromContacts;
    }

    const repository = (
      sock as unknown as {
        signalRepository?: {
          lidMapping?: { getPNForLID?: (lid: string) => Promise<string | null> };
        };
      }
    ).signalRepository;
    const getPNForLID = repository?.lidMapping?.getPNForLID;
    if (!getPNForLID) {
      logger.warn({ context: 'LidResolver', message: 'LID store no disponible', lidJid });
      return null;
    }

    try {
      const pnJid = await getPNForLID.call(repository?.lidMapping, normalizedLid);
      if (!pnJid) {
        logger.warn({
          context: 'LidResolver',
          message: 'No se encontró teléfono para LID',
          lidJid,
        });
        return null;
      }

      const phone = extractPhone(pnJid);
      this.lidPhoneCache.set(normalizedLid, phone);
      contactsCache.linkPhone(normalizedLid, pnJid);
      return phone;
    } catch (error) {
      logger.warn({ context: 'LidResolver', message: 'Error resolviendo LID', lidJid, error });
      return null;
    }
  }

  static clearCache(): void {
    this.lidPhoneCache.clear();
  }

  static invalidate(jid: string): void {
    this.lidPhoneCache.delete(normalizeJid(jid));
  }
}

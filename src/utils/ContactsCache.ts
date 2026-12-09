/**
 * ContactsCache.ts
 *
 * Contact metadata cache keyed by phone number.
 *
 * Resolving a display name normally requires a group metadata round-trip, which
 * is far too expensive to do per message. Names are instead harvested from
 * inbound messages, from contact sync events and from a one-time warm of each
 * group's participant list.
 *
 * Keys are the bare phone number (domain and device suffix stripped) so a user
 * is recognised identically whether referenced by phone number or by LID.
 * Contact sync also stores the WhatsApp username and maps a LID to its phone
 * number, which is what `.menu` and `!profile` display.
 *
 * Unbounded by design: it only grows with distinct participants and is cheap to
 * hold. Entries expire only on restart.
 *
 * @author **Carlos G**
 * @created 2026-04-07
 */

import type { WASocket } from 'baileys';
import { logError } from '@/utils/logger.js';
import type { MessageContext } from '@/types/index.js';

/** Structural subset of Baileys' `Contact` that this cache understands. */
export interface ContactLike {
  id?: string | null;
  lid?: string | null;
  phoneNumber?: string | null;
  name?: string | null;
  notify?: string | null;
  verifiedName?: string | null;
  username?: string | null;
}

/** Strips domain, device suffix and non-digits so PN and LID forms match. */
export function normalizeContactKey(jid: string): string {
  return jid.split('@')[0].split(':')[0].replace(/\D/g, '');
}

class ContactsCache {
  /** Phone number -> display name. */
  private cache = new Map<string, string>();
  /** Phone number -> WhatsApp username (without the leading `@`). */
  private usernames = new Map<string, string>();
  /** LID -> phone number, so a LID participant can still show a phone. */
  private phones = new Map<string, string>();
  /** Groups whose participant list has already been warmed. */
  private loadedGroups = new Set<string>();

  /**
   * Stores a display name. Placeholder values are ignored so a real name is
   * never overwritten by the generic fallback.
   */
  set(jid: string, name: string): void {
    if (!name || name === 'User' || name === 'Usuario') return;
    this.cache.set(normalizeContactKey(jid), name);
  }

  /** Cached display name for a JID, or undefined when unknown. */
  get(jid: string): string | undefined {
    return this.cache.get(normalizeContactKey(jid));
  }

  /**
   * Ingests a Baileys contact, storing its name, username and LID-to-phone
   * mapping. Every field is optional in WhatsApp's sync events, so a partial
   * contact only updates what it actually carries.
   */
  ingestContact(contact: ContactLike): void {
    const phone = contact.phoneNumber ? normalizeContactKey(contact.phoneNumber) : '';
    const lid = contact.lid ? normalizeContactKey(contact.lid) : '';
    const id = contact.id ? normalizeContactKey(contact.id) : '';
    const primary = phone || id;

    if (lid && primary) this.phones.set(lid, primary);
    if (contact.username && primary) {
      this.usernames.set(primary, contact.username.replace(/^@/, ''));
    }

    const name = contact.name || contact.notify || contact.verifiedName;
    if (name && primary) this.set(primary, name);
    if (name && id) this.set(id, name);
    if (name && lid) this.set(lid, name);
  }

  /** WhatsApp username for a JID, without the `@`, or undefined. */
  getUsername(jid: string): string | undefined {
    return this.usernames.get(this.resolvePrimary(jid));
  }

  /**
   * Phone number for a JID. LID participants are mapped back to their phone
   * through contact sync; a phone-number JID resolves to itself.
   */
  getPhone(jid: string): string | undefined {
    const key = normalizeContactKey(jid);
    if (this.phones.has(key)) return this.phones.get(key);
    // A LID without a synced phone cannot be presented as a phone number.
    if (jid.includes('@lid')) return undefined;
    return key.length >= 8 && key.length <= 15 ? key : undefined;
  }

  /** Maps a LID or phone key to the canonical phone when one is known. */
  private resolvePrimary(jid: string): string {
    const key = normalizeContactKey(jid);
    return this.phones.get(key) ?? key;
  }

  /**
   * Resolves a display name, falling back to a group metadata lookup and then
   * to a generic placeholder so callers always receive something printable.
   * The raw JID is never returned: it would leak the uid/lid digits instead
   * of a human name.
   */
  async getContactName(ctx: MessageContext, jid: string): Promise<string> {
    const cached = this.get(jid);
    if (cached) return cached;

    // Participant names only exist in groups; groupMetadata throws on DMs.
    if (ctx.chat.jid.endsWith('@g.us')) {
      try {
        const groupMeta = await ctx.sock.groupMetadata(ctx.chat.jid);
        const targetBase = normalizeContactKey(jid);

        const participant = groupMeta.participants.find(
          p => normalizeContactKey(p.id) === targetBase,
        );

        if (participant) {
          this.ingestContact(participant);
          const name = participant.notify || participant.name || participant.verifiedName;

          if (name) {
            this.set(participant.id, name);
            return name;
          }
        }
      } catch (error) {
        logError('[ContactsCache]', error);
      }
    }

    return 'Usuario';
  }

  /**
   * Preloads every participant name for a group exactly once.
   * The loaded-group guard is set before the fetch, so concurrent warmups of the
   * same group collapse into a single metadata request.
   */
  async warmGroup(sock: WASocket, groupJid: string): Promise<void> {
    if (this.loadedGroups.has(groupJid)) return;
    this.loadedGroups.add(groupJid);

    try {
      const meta = await sock.groupMetadata(groupJid);
      for (const p of meta.participants) {
        this.ingestContact(p);
      }
    } catch (error) {
      logError('ContactsCache.loadParticipants', error);
    }
  }
}

export const contactsCache = new ContactsCache();

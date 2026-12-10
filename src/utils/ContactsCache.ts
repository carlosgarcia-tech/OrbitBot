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

/** Identity metadata Baileys attaches to every `WAMessageKey`. */
export interface MessageIdentityLike {
  participant?: string | null;
  participantAlt?: string | null;
  participantUsername?: string | null;
  remoteJid?: string | null;
  remoteJidAlt?: string | null;
  remoteJidUsername?: string | null;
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
  /** In-flight group warmups, so concurrent callers share one request. */
  private groupWarmups = new Map<string, Promise<void>>();
  /** LIDs whose store lookup failed recently, to avoid a usync per message. */
  private failedLidLookups = new Map<string, number>();

  /** How long a failed LID lookup is remembered before retrying. */
  private static readonly LID_RETRY_MS = 60_000;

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
    const id = contact.id ? normalizeContactKey(contact.id) : '';
    const phone = contact.phoneNumber ? normalizeContactKey(contact.phoneNumber) : '';
    // `id` may itself be the LID when WhatsApp addresses a contact by LID and
    // does not duplicate it into `lid`.
    const idIsLid = contact.id?.includes('@lid') ?? false;
    const lid = normalizeContactKey(contact.lid ?? (idIsLid ? (contact.id ?? '') : ''));
    const primary = phone || id;

    if (lid && phone && lid !== phone) this.phones.set(lid, phone);
    if (contact.username) {
      for (const candidate of [primary, phone, id, lid]) {
        if (candidate) this.storeUsername(candidate, contact.username);
      }
    }

    const name = contact.name || contact.notify || contact.verifiedName;
    for (const candidate of [primary, phone, id, lid]) {
      if (name && candidate) this.set(candidate, name);
    }
  }

  /**
   * Ingests the identity metadata attached to a message key. This is where
   * Baileys exposes the sender's WhatsApp `@username` and the alternate
   * phone/LID form, so every inbound message feeds the cache even before a
   * contact-sync event arrives.
   */
  ingestMessageIdentity(key: MessageIdentityLike, pushName?: string | null): void {
    const primary = key.participant ?? key.remoteJid ?? '';
    const alternate = key.participant ? key.participantAlt : key.remoteJidAlt;
    const username = key.participant ? key.participantUsername : key.remoteJidUsername;

    if (primary && alternate) this.linkAlternateJids(primary, alternate);

    for (const jid of [primary, alternate]) {
      if (!jid) continue;
      if (pushName) this.set(jid, pushName);
      if (username) this.storeUsername(jid, username);
    }
  }

  /**
   * Maps the LID and phone-number forms of the same person. Only the LID needs
   * to point at the phone: a phone JID already resolves to itself.
   */
  private linkAlternateJids(first: string, second: string): void {
    const firstKey = normalizeContactKey(first);
    const secondKey = normalizeContactKey(second);
    if (!firstKey || !secondKey || firstKey === secondKey) return;

    if (first.endsWith('@lid') && !second.endsWith('@lid')) {
      this.phones.set(firstKey, secondKey);
    } else if (second.endsWith('@lid') && !first.endsWith('@lid')) {
      this.phones.set(secondKey, firstKey);
    }
  }

  /** Stores a username under the phone form and under the JID's own key. */
  private storeUsername(jid: string, username: string): void {
    const clean = username.replace(/^@/, '').trim();
    if (!clean) return;
    const primary = this.resolvePrimary(jid);
    this.usernames.set(primary, clean);
    this.usernames.set(normalizeContactKey(jid), clean);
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
    // Only user JIDs are phone numbers; groups, channels and broadcasts share
    // the same numeric shape but are not people.
    if (jid.includes('@') && !jid.includes('@s.whatsapp.net')) return undefined;
    return key.length >= 8 && key.length <= 15 ? key : undefined;
  }

  /**
   * Canonical JID used to read a user's record. When the sender is a LID and
   * its phone is known, return the phone-number JID so a record registered
   * before the LID migration is found instead of a fresh `User` row.
   */
  resolveUserJid(jid: string): string {
    const phone = this.getPhone(jid);
    return phone ? `${phone}@s.whatsapp.net` : jid;
  }

  /**
   * Records a LID → phone relationship discovered outside contact sync (for
   * example Baileys' own LID store or a `lid-mapping.update` event).
   */
  linkPhone(lidJid: string, phoneJid: string): void {
    this.linkAlternateJids(lidJid, phoneJid);
  }

  /**
   * Fills in a missing LID → phone mapping from Baileys' LID store. The store
   * is populated from envelopes and history, so it covers senders whose message
   * key did not carry `participantAlt`. A slow lookup is bounded by `timeoutMs`
   * so it can run on the inbound hot path without stalling commands.
   */
  async hydrateLid(sock: WASocket, jid: string, timeoutMs: number = 1500): Promise<void> {
    if (!jid.includes('@lid')) return;
    const key = normalizeContactKey(jid);
    if (!key || this.phones.has(key)) return;

    const lastFailure = this.failedLidLookups.get(key);
    if (lastFailure && Date.now() - lastFailure < ContactsCache.LID_RETRY_MS) return;

    const lidJid = `${key}@lid`;
    const repository = (
      sock as unknown as {
        signalRepository?: {
          lidMapping?: { getPNForLID?: (lid: string) => Promise<string | null> };
        };
      }
    ).signalRepository;
    const getPNForLID = repository?.lidMapping?.getPNForLID;
    if (!getPNForLID) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<null>(resolve => {
        timer = setTimeout(() => resolve(null), timeoutMs);
      });
      const phone = await Promise.race([getPNForLID.call(repository?.lidMapping, lidJid), timeout]);
      if (phone) {
        this.linkPhone(lidJid, phone);
        this.failedLidLookups.delete(key);
      } else {
        this.failedLidLookups.set(key, Date.now());
      }
    } catch (error) {
      this.failedLidLookups.set(key, Date.now());
      logError('[ContactsCache] hydrateLid', error);
    } finally {
      if (timer) clearTimeout(timer);
    }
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

        const participant = groupMeta.participants.find(p =>
          [p.id, p.lid, p.phoneNumber]
            .filter((value): value is string => Boolean(value))
            .some(value => normalizeContactKey(value) === targetBase),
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
   *
   * Concurrent warmups of the same group share a single metadata request, and
   * a failed fetch is retried on the next message instead of being cached as
   * done. Participants are ingested through `ingestContact`, which also learns
   * the LID → phone mapping from `phoneNumber`.
   */
  async warmGroup(sock: WASocket, groupJid: string): Promise<void> {
    if (this.loadedGroups.has(groupJid)) return;

    const inflight = this.groupWarmups.get(groupJid);
    if (inflight) return inflight;

    const warmup = (async () => {
      try {
        const meta = await sock.groupMetadata(groupJid);
        for (const p of meta.participants) {
          this.ingestContact(p);
        }
        this.loadedGroups.add(groupJid);
      } catch (error) {
        logError('ContactsCache.loadParticipants', error);
      } finally {
        this.groupWarmups.delete(groupJid);
      }
    })();

    this.groupWarmups.set(groupJid, warmup);
    return warmup;
  }
}

export const contactsCache = new ContactsCache();

/**
 * ImageHelper.ts
 *
 * Resolves which image a command should operate on.
 *
 * Commands that accept "an image" must handle several ways of supplying it:
 * a directly attached image, a quoted image, or no image at all (in which case a
 * profile picture stands in). These helpers centralise that precedence so every
 * command behaves the same way.
 *
 * All lookups return null instead of throwing, since a missing profile picture
 * is normal and should not fail the command.
 *
 * @author **Carlos G**
 * @created 2026-04-07
 */

import type { MessageContext } from '@/types/index.js';
import { logError, logger } from '@/utils/logger.js';
import { findAssetFile } from '@/utils/assetHelper.js';
import { contactsCache } from '@/utils/ContactsCache.js';
import { LidResolver } from '@/services/permission/LidResolver.js';
import { normalizeJid } from '@/services/permission/JidService.js';

/** Per-attempt bound; WhatsApp can stay silent when there is no privacy token. */
const PROFILE_PIC_ATTEMPT_MS = 4_000;
/** A resolved URL stays good for a while; avoid re-querying on every command. */
const PROFILE_PIC_TTL_MS = 10 * 60_000;
/** Remember a missing picture briefly so private users do not add latency. */
const PROFILE_PIC_NEGATIVE_TTL_MS = 3 * 60_000;

interface CachedPicture {
  url: string | null;
  expiresAt: number;
}

/** Errors WhatsApp returns when it will not share a picture. Not exceptional. */
function isPrivacyError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /not-authorized|item-not-found|forbidden|not found|404/i.test(message);
}

/** Races a promise against a timer, clearing the timer when the promise settles. */
async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });

  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class ImageHelper {
  /** data URI of the packaged default avatar; computed once, reused. */
  private static defaultProfileUri: string | null | undefined;

  /** Positive and negative lookups, keyed by the normalised JID. */
  private static readonly pictureCache = new Map<string, CachedPicture>();

  private static getDefaultProfileUri(): string | null {
    if (ImageHelper.defaultProfileUri === undefined) {
      const buf = findAssetFile('default-profile.jpg');
      ImageHelper.defaultProfileUri = buf
        ? `data:image/jpeg;base64,${buf.toString('base64')}`
        : null;
    }
    return ImageHelper.defaultProfileUri;
  }

  /** Clears cached picture lookups. Exists so tests start from a clean slate. */
  static clearPictureCache(): void {
    ImageHelper.pictureCache.clear();
  }

  private static readPictureCache(jid: string): string | null | undefined {
    const entry = ImageHelper.pictureCache.get(jid);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      ImageHelper.pictureCache.delete(jid);
      return undefined;
    }
    return entry.url;
  }

  private static writePictureCache(jid: string, url: string | null): void {
    ImageHelper.prunePictureCache();
    ImageHelper.pictureCache.set(jid, {
      url,
      expiresAt: Date.now() + (url ? PROFILE_PIC_TTL_MS : PROFILE_PIC_NEGATIVE_TTL_MS),
    });
  }

  /** Keeps the cache bounded when a busy bot sees a large number of users. */
  private static prunePictureCache(): void {
    if (ImageHelper.pictureCache.size < 5_000) return;

    const now = Date.now();
    for (const [jid, entry] of ImageHelper.pictureCache) {
      if (entry.expiresAt <= now) ImageHelper.pictureCache.delete(jid);
    }
  }

  /**
   * Identifiers to try for one person, most reliable first.
   *
   * WhatsApp addresses some users by LID and others by phone number, and a
   * picture query that works for one form can return `not-authorized` for the
   * other. The contact cache knows the pair from message keys; Baileys' LID
   * store covers senders whose key omitted the alternate JID.
   */
  private static async pictureCandidates(
    sock: MessageContext['sock'],
    jid: string,
  ): Promise<string[]> {
    const candidates: string[] = [jid];

    const phone =
      contactsCache.getPhone(jid) ??
      (jid.endsWith('@lid') ? await LidResolver.resolve(sock, jid) : undefined);

    if (phone) {
      candidates.unshift(`${phone}@s.whatsapp.net`);
    }

    return [...new Set(candidates)];
  }

  /** Runs one Baileys picture query with its own timeout. */
  private static async queryPicture(
    sock: MessageContext['sock'],
    jid: string,
    timeoutMs: number,
  ): Promise<string | null> {
    try {
      // The third arg bounds Baileys' own protocol wait; the race guarantees we
      // bail out even when the server never replies (no privacy token).
      const url = await withTimeout(
        sock.profilePictureUrl(jid, 'image', timeoutMs),
        timeoutMs,
        `profile picture query (${jid})`,
      );
      return url || null;
    } catch (error) {
      if (isPrivacyError(error)) {
        logger.debug(`[ImageHelper] Picture unavailable for ${jid}`, { error });
      } else {
        logError('[ImageHelper]', error);
      }
      return null;
    }
  }

  /**
   * Queries every candidate at once and returns the first URL that resolves.
   *
   * The LID and phone forms hit the same server record, so running them in
   * parallel costs no extra correctness and halves the worst-case wait: a
   * reachable picture answers in one round-trip, and a private user costs a
   * single attempt timeout instead of one per candidate.
   */
  private static firstPicture(
    sock: MessageContext['sock'],
    candidates: string[],
    timeoutMs: number,
  ): Promise<string | null> {
    if (candidates.length === 0) return Promise.resolve(null);

    return new Promise<string | null>(resolve => {
      let pending = candidates.length;
      let settled = false;

      for (const candidate of candidates) {
        void ImageHelper.queryPicture(sock, candidate, timeoutMs).then(url => {
          pending -= 1;
          if (settled) return;
          if (url) {
            settled = true;
            resolve(url);
          } else if (pending === 0) {
            settled = true;
            resolve(null);
          }
        });
      }
    });
  }

  /**
   * WhatsApp refuses to answer picture queries for users it has no privacy
   * token for, and Baileys' profilePictureUrl has no default timeout. Every
   * lookup goes through here: tries the known LID and phone forms within one
   * bounded budget, caches the result, and returns null on any failure so a
   * missing picture can never stall or crash a command.
   */
  static async safeProfilePicUrl(
    sock: MessageContext['sock'],
    jid: string,
  ): Promise<string | null> {
    const key = normalizeJid(jid);
    if (!key) return null;

    const cached = ImageHelper.readPictureCache(key);
    if (cached !== undefined) return cached;

    const candidates = await ImageHelper.pictureCandidates(sock, key);
    const url = await ImageHelper.firstPicture(sock, candidates, PROFILE_PIC_ATTEMPT_MS);

    if (url) {
      for (const known of candidates) ImageHelper.writePictureCache(known, url);
      ImageHelper.writePictureCache(key, url);
      return url;
    }

    ImageHelper.writePictureCache(key, null);
    return null;
  }

  /**
   * Profile picture of the mentioned user, falling back to the sender's.
   * @returns Image URL, or null when neither has a picture.
   */
  static async getProfileImage(ctx: MessageContext): Promise<string | null> {
    const mentionedJid = ctx.mentionedJid;
    const targetJid = mentionedJid || ctx.sender.jid;
    const url = await ImageHelper.safeProfilePicUrl(ctx.sock, targetJid);
    // Only when there is genuinely no picture to fetch: fall back to the
    // packaged default avatar so picture-based commands never run empty.
    return url ?? ImageHelper.getDefaultProfileUri();
  }

  /**
   * Profile pictures of the sender and the mentioned user, for two-avatar cards.
   *
   * When the mentioned user has no picture the sender's is reused, so
   * two-avatar commands still produce a complete image instead of a blank half.
   */
  static async getTwoProfileImages(ctx: MessageContext): Promise<[string | null, string | null]> {
    const mentionedJid = ctx.mentionedJid;

    const image1 = await ImageHelper.safeProfilePicUrl(ctx.sock, ctx.sender.jid);
    const image2 = mentionedJid
      ? await ImageHelper.safeProfilePicUrl(ctx.sock, mentionedJid)
      : null;

    const fallback = image1 ?? image2 ?? ImageHelper.getDefaultProfileUri();
    return [image1 ?? fallback, image2 ?? fallback];
  }

  /**
   * Best available image, in precedence order:
   * attached image, quoted image, then the profile picture of the mentioned
   * user, the quoting user, or finally the sender.
   */
  static async getImageOrProfile(ctx: MessageContext): Promise<string | null> {
    const msg = ctx.message.message;
    const directImage = msg?.imageMessage;
    const quotedMsg = ctx.contextInfo?.quotedMessage;
    const quotedImage = quotedMsg?.imageMessage;
    const mentionedJid = ctx.mentionedJid;
    const quotedSender = ctx.contextInfo?.quotedMessage ? ctx.quotedParticipant : null;

    if (directImage?.url) {
      return directImage.url;
    }

    if (quotedImage?.url) {
      return quotedImage.url;
    }

    const targetJid = mentionedJid || quotedSender || ctx.sender.jid;
    const profileUrl = await ImageHelper.safeProfilePicUrl(ctx.sock, targetJid);
    return profileUrl ?? ImageHelper.getDefaultProfileUri();
  }
}

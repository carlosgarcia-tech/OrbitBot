/**
 * MediaMessageCache.ts
 *
 * Keeps the most recent inbound media messages (full WAMessage objects, with
 * the CDN url intact) so commands can download media the user QUOTED.
 *
 * Why: WhatsApp strips the CDN url (and the thumbnailDirectPath) from quoted
 * media stubs in contextInfo, so rebuilding a synthetic message from
 * `ctx.quoted` and calling `downloadMediaMessage` fails with
 * '"imageMessage" message is not a media message'. The original message —
 * captured at reception — still has the url.
 *
 * Bounded (LRU-ish via Map insertion order) and best-effort: lookups miss
 * silently after eviction, restarts, or for media older than the cap.
 *
 * @author **Carlos G**
 * @created 2026-11-17
 */

import type { proto, WAMessage } from 'baileys';
import { logError, logger } from '@/utils/logger.js';

/** One day of a busy group is hundreds of messages; 300 covers plenty of history. */
const MAX_ENTRIES = 300;

/** Unwraps ephemeral/view-once envelopes (they can nest). */
function unwrapMessage(message?: proto.IMessage | null): proto.IMessage | undefined {
  let content = message ?? undefined;
  for (let depth = 0; depth < 3; depth++) {
    const inner =
      content?.ephemeralMessage?.message ??
      content?.viewOnceMessage?.message ??
      content?.viewOnceMessageV2?.message ??
      content?.viewOnceMessageV2Extension?.message;
    if (!inner) break;
    content = inner;
  }
  return content;
}

/**
 * Whether a message is worth caching: it carries media, or it arrived inside a
 * wrapper (ephemeral/view-once) that may hide one.
 *
 * Pure and synchronous, so callers can use it as a cheap gate before paying for
 * the `seen` diagnostics in `put()`.
 */
export function hasCacheableMedia(message: WAMessage): boolean {
  const raw = message.message;
  const content = unwrapMessage(raw);
  const isWrapped = content !== raw;
  return (
    isWrapped ||
    Boolean(
      content?.imageMessage ||
      content?.videoMessage ||
      content?.stickerMessage ||
      content?.audioMessage ||
      (message.message as { audioStickerMessage?: { message?: { stickerMessage?: unknown } } })
        ?.audioStickerMessage?.message?.stickerMessage,
    )
  );
}

export class MediaMessageCache {
  readonly maxSize = MAX_ENTRIES;
  private readonly store = new Map<string, WAMessage>();
  /** Last cacheable (media/wrapped) messages, for failure diagnostics. */
  private readonly seen: Array<{
    id: string;
    chat: string;
    keys: string[];
    contentKeys: string[];
    viewOnce: boolean;
    /** Server told us the view-once is unavailable (`<unavailable type="view_once">`). */
    isViewOnce: boolean;
    fromMe: boolean;
    participant?: string;
    stub?: number;
    stubParams?: string[];
    at: number;
  }> = [];

  /**
   * Caches media and view-once messages (or wrapped messages). Best-effort.
   * Plain text is ignored before the `seen` diagnostics, so group chatter does
   * not pay for the cache on every message.
   */
  put(message: WAMessage): void {
    try {
      const id = message.key?.id;
      const remoteJid = message.key?.remoteJid;
      if (!id || !remoteJid) return;

      // Cheap media gate first: `seen` is diagnostics and must not cost on
      // every plain-text message.
      if (!hasCacheableMedia(message)) return;

      const raw = message.message;
      const content = unwrapMessage(raw);
      const viewOnce = Boolean(
        raw?.viewOnceMessage || raw?.viewOnceMessageV2 || raw?.viewOnceMessageV2Extension,
      );

      this.seen.push({
        id,
        chat: remoteJid,
        keys: raw ? Object.keys(raw) : [],
        contentKeys: content ? Object.keys(content) : [],
        viewOnce,
        isViewOnce: Boolean(message.key?.isViewOnce),
        fromMe: Boolean(message.key?.fromMe),
        participant: message.key?.participant ?? undefined,
        stub: message.messageStubType ?? undefined,
        stubParams: message.messageStubParameters ?? undefined,
        at: Date.now(),
      });
      if (this.seen.length > 20) this.seen.shift();

      const key = `${remoteJid}:${id}`;
      this.store.delete(key); // refresh insertion order
      this.store.set(key, message);

      // View-once is the fragile case: confirm it reached the cache and with
      // which media fields. Warn level because Docker runs the bot with
      // LOG_LEVEL=warn by default.
      if (viewOnce) {
        const media =
          content?.imageMessage ?? content?.videoMessage ?? content?.audioMessage ?? undefined;
        logger.warn('[MediaMessageCache] view-once guardado', {
          id,
          chat: remoteJid,
          keys: content ? Object.keys(content) : [],
          url: Boolean(media?.url),
          directPath: Boolean(media?.directPath),
        });
      }

      while (this.store.size > MAX_ENTRIES) {
        const oldest = this.store.keys().next().value;
        if (oldest === undefined) break;
        this.store.delete(oldest);
      }
    } catch (error) {
      logError('[MediaMessageCache]', error);
    }
  }

  /** Original message for a quoted reference, or undefined when unknown. */
  get(remoteJid: string, messageId: string): WAMessage | undefined {
    if (!messageId) return undefined;
    if (remoteJid) {
      const exact = this.store.get(`${remoteJid}:${messageId}`);
      if (exact) return exact;
    }
    // The same chat can be addressed as PN, LID or group JID; ids are unique.
    for (const message of this.store.values()) {
      if (message.key?.id === messageId) return message;
    }
    return undefined;
  }

  clear(): void {
    this.store.clear();
    this.seen.length = 0;
  }

  /** Number of cached entries. Diagnostics only. */
  get size(): number {
    return this.store.size;
  }

  /** Cached message ids for a chat, oldest first. Diagnostics only. */
  ids(remoteJid: string): string[] {
    const prefix = `${remoteJid}:`;
    return [...this.store.keys()]
      .filter(key => key.startsWith(prefix))
      .map(key => key.slice(prefix.length));
  }

  /**
   * Last cacheable (media/wrapped) messages seen for a chat, newest last.
   * Plain text no longer enters this diagnostic ring: it is dropped by the
   * cheap media gate in `put()`.
   */
  recent(remoteJid: string): Array<{
    id: string;
    keys: string[];
    contentKeys: string[];
    viewOnce: boolean;
    isViewOnce: boolean;
    fromMe: boolean;
    participant?: string;
    stub?: number;
    stubParams?: string[];
    ageSeconds: number;
  }> {
    const now = Date.now();
    return this.seen
      .filter(item => !remoteJid || item.chat === remoteJid)
      .map(
        ({
          id,
          keys,
          contentKeys,
          viewOnce,
          isViewOnce,
          fromMe,
          participant,
          stub,
          stubParams,
          at,
        }) => ({
          id,
          keys,
          contentKeys,
          viewOnce,
          isViewOnce,
          fromMe,
          participant,
          stub,
          stubParams,
          ageSeconds: Math.round((now - at) / 1000),
        }),
      );
  }
}

export const mediaMessageCache = new MediaMessageCache();

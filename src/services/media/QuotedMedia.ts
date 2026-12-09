/**
 * QuotedMedia.ts
 *
 * Resolves where media in a quoted reply comes from and downloads it.
 *
 * WhatsApp quoted context can be stripped: the stub may keep the mediaKey and
 * mimetype but lose the CDN URL. The pipeline therefore caches every inbound
 * message with media, and this module prefers that cached original over the
 * stub when building the download request.
 *
 * Shared by every command that works from a quoted image, video, sticker or
 * audio (`!saudio`, `!audio`, …) so the cache-first rule has one owner.
 *
 * @author **Carlos G**
 * @github carlosgarcia-tech
 * @tiktok carlos.grcia0
 * @instagram carlos.gxv
 * @created 2026-03-16
 */

import { downloadMediaMessage, type proto, type WAMessage } from 'baileys';
import type { MessageContext } from '@/types/index.js';
import { mediaMessageCache } from './MediaMessageCache.js';

/** How to obtain one media piece: real message, cache id or quoted stub. */
export interface MediaSource {
  /** The original message, when it is the one being handled. */
  message?: WAMessage;
  /** Message id used to find the cached original. */
  id?: string;
  /** Quoted content, used to build a download request when cache misses. */
  content?: proto.IMessage;
}

/**
 * Full quoted message when cached; the stripped stub as last resort.
 *
 * @param ctx Message context with a quoted reply.
 * @returns Quoted content with intact media URLs when available.
 */
export function quotedContent(ctx: MessageContext): proto.IMessage | undefined {
  const msgId = ctx.quotedMessageId;
  const cached = msgId ? mediaMessageCache.get(ctx.chat.jid, msgId) : undefined;
  return cached?.message ?? ctx.quoted;
}

/**
 * Builds the message used to download one media piece.
 *
 * Prefers the direct message, then the cached original (URL intact) and only
 * then the quoted stub.
 *
 * @param ctx Message context that owns the chat JID.
 * @param source Where the media comes from.
 * @returns A message Baileys can download.
 */
export function resolveMediaMessage(ctx: MessageContext, source: MediaSource): WAMessage {
  const cached = source.id ? mediaMessageCache.get(ctx.chat.jid, source.id) : undefined;
  if (source.message) return source.message;
  if (cached) return cached;

  return {
    key: {
      id: source.id || '',
      remoteJid: ctx.chat.jid,
      fromMe: false,
    },
    message: source.content,
    messageTimestamp: Date.now(),
    pushName: '',
    status: 0,
  };
}

/**
 * Downloads one media piece as a buffer.
 *
 * @param ctx Message context that owns the chat JID.
 * @param source Where the media comes from.
 * @returns The decrypted media bytes.
 * @throws When Baileys cannot download the media (expired URL, wrong key…).
 */
export async function downloadMediaSource(
  ctx: MessageContext,
  source: MediaSource,
): Promise<Buffer> {
  return (await downloadMediaMessage(resolveMediaMessage(ctx, source), 'buffer', {})) as Buffer;
}

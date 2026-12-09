/**
 * AntilinkGuard.ts
 *
 * Per-group antilink moderation (delete/kick). Runs before command resolution
 * so it also covers plain messages, replacing the dead AntilinkMiddleware that
 * was never registered in any pipeline.
 *
 * Owners and group admins are exempt; commands go through the permission chain
 * anyway, so only their text is inspected here.
 *
 * @author **Carlos G**
 * @github carlosgarcia-tech
 * @tiktok carlos.grcia0
 * @instagram carlos.gxv
 * @created 2026-03-16
 */

import type { MessageContext } from '../MessageContext.js';
import { cacheManager } from '@/core/CacheManager.js';
import { logError } from '@/utils/logger.js';
import { antilinkService } from '@/services/moderation/AntilinkService.js';

export class AntilinkGuard {
  /**
   * Deletes or kicks on a blocked link.
   *
   * @param ctx Message context under inspection.
   * @param messageId Dedup key, marked when the guard consumes the message.
   * @returns True when the guard consumed the message.
   */
  async handle(ctx: MessageContext, messageId: string): Promise<boolean> {
    if (!ctx.text || typeof ctx.text !== 'string') return false;
    if (ctx.sender.isOwner) return false;

    const checkResult = antilinkService.getBlockedLinkInfo(ctx.chat.jid, ctx.text);
    if (!checkResult.blocked) return false;

    // Exempt group admins (permission lookup is LRU-cached, so this is cheap
    // and only runs for messages that actually contain a blocked link).
    await ctx.loadSenderPermissions();
    if (ctx.sender.isAdmin) return false;

    try {
      if (checkResult.action === 'kick' && ctx.chat.isBotAdmin) {
        const senderJid = ctx.message.key.participant ?? null;
        if (senderJid) {
          await ctx.sock.groupParticipantsUpdate(ctx.chat.jid, [senderJid], 'remove');
          await ctx.reply(
            `Enlace bloqueado: *${checkResult.link?.domain || checkResult.link?.raw}*\nExpulsado automáticamente.`,
          );
          cacheManager.markMessageProcessed(messageId);
          return true;
        }
      }
      await ctx.sock.sendMessage(ctx.chat.jid, { delete: ctx.message.key });
      await ctx.reply(`Enlace bloqueado: *${checkResult.link?.domain || checkResult.link?.raw}*`);
    } catch (error) {
      logError('[Antilink]', error);
    }
    cacheManager.markMessageProcessed(messageId);
    return true;
  }
}

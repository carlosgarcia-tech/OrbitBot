/**
 * BalcardCommand.ts
 *
 * creative command `balcard` — Generates a balance card
 * Usage: !balcard [accentColor]
 *
 * @author **Carlos G**
 */

import { Command } from '../../Command.js';
import { ImageHelper } from '@/utils/ImageHelper.js';
import { serviceManager } from '@/services/system/Servicemanager.js';
import {
  CommandCategory,
  CommandContext,
  PermissionLevel,
  type MessageContext,
} from '@/types/index.js';
import { BalanceCardService } from '@services/canvas/BalanceCardService.js';
import { contactsCache } from '@/utils/ContactsCache.js';

/** Command handler for `!balcard`: Generates a balance card. */
export class BalcardCommand extends Command {
  name = 'balcard';
  description = 'Genera tarjeta de balance';
  category = CommandCategory.CREATIVE;
  aliases = [];
  cooldown = 10000;
  contexts = [CommandContext.BOTH];
  usage = '!balcard [accentColor]';
  examples = ['!balcard', '!balcard #FF6B6B'];
  permissions = { user: [PermissionLevel.USER], bot: [] };

  async execute(ctx: MessageContext): Promise<void> {
    await ctx.react('💳');

    const targetJid = ctx.sender.jid;
    const userJid = contactsCache.resolveUserJid(targetJid);

    const [userData, progress, avatarUrl] = await Promise.all([
      serviceManager.userService.getUser(userJid),
      serviceManager.levelService.getLevelProgress(userJid),
      // The picture is a network lookup; fetch it alongside the DB reads.
      ImageHelper.getProfileImage(ctx),
    ]);

    const args = ctx.args || [];
    const accentColor = args[0]?.startsWith('#') ? args[0] : undefined;

    const displayName =
      userData.name && userData.name !== 'User' ? userData.name : ctx.sender.pushName || 'User';
    const username = displayName.substring(0, 20);
    const discriminator = userJid.split('@')[0].slice(-4);

    try {
      const cardBuffer = await BalanceCardService.generate({
        avatarUrl: avatarUrl ?? '',
        username,
        handle: contactsCache.getUsername(targetJid),
        phone: contactsCache.getPhone(targetJid),
        discriminator,
        money: userData.money,
        xp: progress.currentXP,
        level: userData.level,
        levelProgress: progress.percentage,
        accentColor,
      });

      await ctx.sock.sendMessage(ctx.chat.jid, {
        image: cardBuffer,
        caption: `💳 Balance card de *${username}*`,
      });
    } catch {
      await ctx.reply('❌ No pude generar la tarjeta, intenta de nuevo.');
    }
  }
}

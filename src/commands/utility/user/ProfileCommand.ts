/**
 * ProfileCommand.ts
 *
 * utility command `profile` — Show user profile
 * Usage: !profile [@user]
 *
 * @author **Carlos G**
 */

import { Command } from '../../Command.js';
import { CommandCategory } from '@/types/index.js';
import { logError } from '@/utils/logger.js';
import type { MessageContext } from '@/types/index.js';
import { serviceManager } from '@/services/system/Servicemanager.js';
import { formatNumber, formatTime, getUserRole } from '@/utils/helpers.js';
import type { User } from '@/services/database/UserService.js';
import { findAssetFile } from '@/utils/assetHelper.js';
import { ImageHelper } from '@/utils/ImageHelper.js';
import { contactsCache } from '@/utils/ContactsCache.js';
import { LidResolver } from '@/services/permission/LidResolver.js';
import { ProfileCardService } from '@services/canvas/ProfileCardService.js';

interface LevelProgress {
  currentXP: number;
  requiredXP: number;
  percentage: number;
}
/** Optional WhatsApp identity shown on the card and the caption. */
interface ProfileIdentity {
  handle?: string;
  phone?: string;
}
interface ClientStats {
  messagesReceived: number;
  commandsExecuted: number;
  messagesProcessed: number;
  avgProcessingTime?: number;
  queue?: {
    queued: number;
    processing: number;
  };
}

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * Caption layout notes (WhatsApp phone + web):
 * - No box-drawing borders: the font is proportional, so right borders never align.
 * - Only WhatsApp markup (*bold*, _italic_) and plain Unicode symbols that render
 *   as text on every client (· ─ ▰ ▱ ✓ ✗). No emojis, so widths stay stable.
 */

/** Command handler for `!profile`: Show user profile. */
export class ProfileCommand extends Command {
  name = 'profile';
  description = 'Show user profile';
  category = CommandCategory.UTILITY;
  requiresRegistration = true;
  aliases = ['perfil', 'me'];
  usage = '!profile [@user]';
  examples = ['!profile', '!profile @user', '!me'];
  private static logoBuffer: Buffer | null = null;
  private static logoLoaded = false;
  private static readonly DIVIDER = '──────────────';

  async execute(ctx: MessageContext): Promise<void> {
    const mentionedJid = ctx.mentionedJid;
    const targetJid = mentionedJid || ctx.sender.jid;
    const isSelf = targetJid === ctx.sender.jid;
    try {
      const botJid = ctx.sock.user?.id;
      const isBotProfile = this.isBotJid(targetJid, botJid);
      if (isBotProfile) {
        await this.sendBotProfile(ctx);
        return;
      }
      const userJid = contactsCache.resolveUserJid(targetJid);
      const [userData, progress] = await Promise.all([
        serviceManager.userService.getUser(userJid),
        serviceManager.levelService.getLevelProgress(userJid),
      ]);
      const identity = await this.resolveIdentity(ctx, targetJid, userJid);
      const resolvedName = await this.resolveDisplayName(
        ctx,
        targetJid,
        userData,
        identity,
        isSelf,
      );
      const displayData = { ...this.prepareDisplayData(userData), name: resolvedName };
      const message = this.buildProfileCaption(userData, displayData, progress, isSelf, identity);
      await this.sendProfileWithImage(
        ctx,
        targetJid,
        userJid,
        message,
        displayData,
        progress,
        identity,
      );
    } catch (error) {
      logError('[ProfileCommand] Error', error);
      await ctx.reply('❌ Error retrieving profile');
    }
  }

  private isBotJid(targetJid: string, botJid?: string): boolean {
    if (!botJid) return false;
    const targetNumber = targetJid.split('@')[0].split(':')[0];
    const botNumber = botJid.split('@')[0].split(':')[0];
    return targetNumber === botNumber;
  }

  private async sendBotProfile(ctx: MessageContext): Promise<void> {
    const uptime = this.formatUptime(process.uptime() * 1000);
    const client = (global as { client?: { getStats: () => ClientStats } }).client;
    const stats = client?.getStats() || {
      messagesReceived: 0,
      commandsExecuted: 0,
      messagesProcessed: 0,
    };

    const botName = this.sanitizeMarkup(ctx.sock.user?.name || 'OrbitBot');
    const avgTime = stats.avgProcessingTime?.toFixed(0) || 0;

    const message = [
      '*ORBIT BOT*',
      `_online  ·  uptime ${uptime}_`,
      ...this.section('Info', [`Name  ${botName}`, 'Status  online']),
      ...this.section('Statistics', [
        `Messages  ${formatNumber(stats.messagesReceived)}`,
        `Commands  ${formatNumber(stats.commandsExecuted)}`,
        `Processed  ${formatNumber(stats.messagesProcessed)}`,
      ]),
      ...this.section('Performance', [
        `Avg time  ${avgTime}ms  ·  Queue  ${stats.queue?.queued || 0}`,
      ]),
      ...this.section('Features', ['Economy  ·  Games  ·  Moderation  ·  Levels']),
      '',
      ProfileCommand.DIVIDER,
      '_!help for commands_',
    ].join('\n');

    const logoBuffer = this.getDefaultProfile();
    if (logoBuffer) {
      await ctx.sock.sendMessage(ctx.chat.jid, {
        image: logoBuffer,
        caption: message,
      });
    } else {
      await ctx.reply(message);
    }
  }

  private formatUptime(ms: number): string {
    const days = Math.floor(ms / DAY_MS);
    const hours = Math.floor((ms % DAY_MS) / HOUR_MS);
    const minutes = Math.floor((ms % HOUR_MS) / MINUTE_MS);

    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${minutes}m`;
    return `${minutes}m`;
  }

  /**
   * Resolves the WhatsApp profile picture URL for a JID.
   * Returns null if unavailable (private account, no privacy token, etc.).
   */
  private async getProfilePictureUrl(
    ctx: MessageContext,
    targetJid: string,
  ): Promise<string | null> {
    return ImageHelper.safeProfilePicUrl(ctx.sock, targetJid);
  }

  /**
   * Builds the profile card image via ProfileCardService and sends it.
   * Falls back to plain text reply if card generation fails entirely.
   */
  private async sendProfileWithImage(
    ctx: MessageContext,
    targetJid: string,
    userJid: string,
    message: string,
    displayData: User,
    progress: LevelProgress,
    identity: ProfileIdentity,
  ): Promise<void> {
    try {
      // ImageHelper bounds the lookup (LID + phone candidates) and caches it, so
      // the card waits at most a few seconds instead of racing a shorter timer
      // that discarded slow but valid pictures.
      const avatarUrl = await this.getProfilePictureUrl(ctx, targetJid);

      const defaultAvatar = this.getDefaultProfile();
      const defaultAvatarUrl = defaultAvatar
        ? `data:image/png;base64,${defaultAvatar.toString('base64')}`
        : '';
      const resolvedAvatarUrl = avatarUrl || defaultAvatarUrl;

      const cardBuffer = await ProfileCardService.generate({
        avatarUrl: resolvedAvatarUrl,
        fallbackAvatarUrl: defaultAvatarUrl || undefined,
        userId: userJid,
        username: displayData.name,
        handle: identity.handle,
        phone: identity.phone,
        discriminator: userJid.split('@')[0].slice(-4),
        money: displayData.money,
        xp: progress.currentXP,
        requiredXp: progress.requiredXP,
        level: displayData.level,
        levelProgress: progress.percentage,
        role: getUserRole(displayData),
      });

      await ctx.sock.sendMessage(ctx.chat.jid, {
        image: cardBuffer,
        caption: message,
      });
    } catch (error) {
      logError('[ProfileCommand] Card generation failed, falling back to text', error);
      await ctx.reply(message);
    }
  }

  private getDefaultProfile(): Buffer | null {
    if (ProfileCommand.logoLoaded) return ProfileCommand.logoBuffer;

    try {
      const logoBuffer = findAssetFile('profileDefault.png');
      if (logoBuffer) {
        ProfileCommand.logoBuffer = logoBuffer;
        ProfileCommand.logoLoaded = true;
        return ProfileCommand.logoBuffer;
      }
    } catch (error) {
      logError('[ProfileCommand] Could not load default profile logo', error);
    }

    ProfileCommand.logoLoaded = true;
    return null;
  }

  private prepareDisplayData(userData: User): User {
    if (userData.isOwner) {
      return {
        ...userData,
        level: 999,
        xp: 999999,
        money: 999999999,
        warnings: 0,
      };
    }
    return userData;
  }

  /**
   * WhatsApp username/phone for the target; both are optional.
   *
   * The phone drives the license country, so a LID that the contact cache does
   * not know yet is resolved through Baileys' LID store instead of leaving the
   * address to the Hawaii fallback.
   */
  private async resolveIdentity(
    ctx: MessageContext,
    jid: string,
    userJid: string,
  ): Promise<ProfileIdentity> {
    const phone =
      contactsCache.getPhone(jid) ??
      contactsCache.getPhone(userJid) ??
      this.phoneFromJid(userJid) ??
      this.phoneFromJid(jid) ??
      (jid.includes('@lid')
        ? ((await LidResolver.resolve(ctx.sock, jid)) ?? undefined)
        : undefined);

    return {
      handle: contactsCache.getUsername(jid) ?? contactsCache.getUsername(userJid),
      phone,
    };
  }

  /** Extracts the phone digits from a canonical phone-number JID. */
  private phoneFromJid(jid: string): string | undefined {
    if (!jid.endsWith('@s.whatsapp.net')) return undefined;
    const digits = jid.split('@')[0].split(':')[0].replace(/\D/g, '');
    return digits.length >= 8 ? digits : undefined;
  }

  /**
   * Resolves the name shown on the card. The database name is a fallback
   * because auto-created rows store the `User` placeholder; the live WhatsApp
   * push name and the contact cache are the real source.
   */
  private async resolveDisplayName(
    ctx: MessageContext,
    targetJid: string,
    userData: User,
    identity: ProfileIdentity,
    isSelf: boolean,
  ): Promise<string> {
    const candidates = [
      isSelf ? ctx.sender.pushName : undefined,
      contactsCache.get(targetJid),
      identity.phone ? contactsCache.get(`${identity.phone}@s.whatsapp.net`) : undefined,
      userData.name,
      identity.handle,
    ];
    const known = candidates.find(value => value && value !== 'User' && value !== 'Usuario');
    if (known) return known;

    const contactName = await contactsCache.getContactName(ctx, targetJid);
    return contactName && contactName !== 'Usuario' ? contactName : 'User';
  }

  /**
   * Strips WhatsApp formatting characters from user-controlled text so a name
   * like "*hi*" or "_x_" cannot break (or fake) the caption's bold/italic.
   */
  private sanitizeMarkup(text: string): string {
    return text.replace(/[*_~`]/g, '').trim();
  }

  /** Titled block: blank line, bold title, then plain rows. */
  private section(title: string, rows: string[]): string[] {
    return ['', `*${title}*`, ...rows];
  }

  private buildProfileCaption(
    userData: User,
    displayData: User,
    progress: LevelProgress,
    isSelf: boolean,
    identity: ProfileIdentity,
  ): string {
    const isOwner = userData.isOwner;
    const bar = isOwner
      ? '▰'.repeat(10)
      : this.createProgressBar(progress.currentXP, progress.requiredXP, 10);
    const percentage = isOwner ? '100%' : `${progress.percentage}%`;
    const xp = isOwner
      ? '∞'
      : `${formatNumber(progress.currentXP)} / ${formatNumber(progress.requiredXP)}`;

    const userService = serviceManager.userService;
    const canDaily = userService.canClaimDaily(userData);
    const canWeekly = userService.canClaimWeekly(userData);
    const canMonthly = userService.canClaimMonthly(userData);

    let dailyWait = '';
    if (!canDaily && !isOwner) {
      const remaining = userService.getDailyTimeRemaining(userData);
      if (remaining > 0) dailyWait = ` _(${formatTime(remaining)})_`;
    }

    const rpg = userData.stats || { hp: 100, maxHp: 100, atk: 10, def: 5 };
    const mark = (ok: boolean): string => (ok ? '✓' : '✗');

    // Header: name, contact, badges, role
    const lines: string[] = [`*${this.sanitizeMarkup(displayData.name)}*`];
    const contact = [
      identity.handle ? `@${identity.handle}` : '',
      identity.phone ? `+${identity.phone}` : '',
    ]
      .filter(Boolean)
      .join('  ·  ');
    if (contact) lines.push(contact);

    const badges = this.getUserBadges(userData);
    if (badges) lines.push(badges);

    lines.push(
      userData.isBanned
        ? '_banned_'
        : `_${getUserRole(displayData)}  ·  member ${this.getTimeSince(userData.createdAt)}_`,
    );

    lines.push(
      ...this.section(`Level ${displayData.level}`, [`${bar}  ${percentage}`, `XP  ${xp}`]),
      ...this.section('RPG', [`HP ${rpg.hp}/${rpg.maxHp}  ·  ATK ${rpg.atk}  ·  DEF ${rpg.def}`]),
      ...this.section('Economy', [
        `Money  *$${formatNumber(displayData.money)}*`,
        `Items ${displayData.inventory?.length || 0}  ·  Achievements ${displayData.achievements?.length || 0}`,
        `Class  ${userData.currentClass || 'none'}`,
      ]),
      ...this.section('Buffs', this.formatActiveBuffs(userData)),
      ...this.section('Activity', [
        `Commands ${formatNumber(displayData.totalCommands)}  ·  Warns ${displayData.warnings}/3`,
        `Last active  ${this.getTimeSince(userData.updatedAt)}`,
      ]),
      ...this.section('Rewards', [
        isOwner
          ? 'Daily · Weekly · Monthly  _unlimited_'
          : `Daily ${mark(canDaily)}${dailyWait}  ·  Weekly ${mark(canWeekly)}  ·  Monthly ${mark(canMonthly)}`,
      ]),
    );

    if (isSelf && !isOwner) {
      lines.push('', ProfileCommand.DIVIDER, '_!daily  ·  !weekly  ·  !monthly_');
    }

    return lines.join('\n');
  }

  private createProgressBar(current: number, total: number, length: number = 10): string {
    if (total <= 0 || current < 0) return '▰'.repeat(length);
    const percentage = Math.min(Math.max(current / total, 0), 1);
    const filled = Math.floor(percentage * length);
    const empty = Math.max(0, length - filled);
    return '▰'.repeat(filled) + '▱'.repeat(empty);
  }

  private getTimeSince(timestamp: number): string {
    const diff = Date.now() - timestamp;
    const days = Math.floor(diff / DAY_MS);
    const hours = Math.floor((diff % DAY_MS) / HOUR_MS);

    if (days > 30) return `${Math.floor(days / 30)}mo`;
    if (days > 0) return `${days}d`;
    if (hours > 0) return `${hours}h`;
    return 'now';
  }

  /** Badges on a single line, text only ('' when there are none). */
  private getUserBadges(user: User): string {
    const badges: string[] = [];
    if (user.isOwner) badges.push('Owner');
    const now = Date.now();
    const active = (user.activeBuffs || []).filter(b => b.expiresAt === 0 || b.expiresAt > now);
    const has = (id: string): boolean => active.some(b => b.buffId === id);

    if (has('vip_role')) badges.push('VIP');
    if (has('legend_role')) badges.push('Legend');
    if (has('premium_pass')) badges.push('VIP Pass');
    if (has('badge_rich')) badges.push('Rich');
    if (has('badge_lucky')) badges.push('Lucky');
    if (has('badge_pro')) badges.push('Pro');
    if (user.level >= 100) badges.push('Leyenda');
    else if (user.level >= 50) badges.push('Veterano');

    return badges.length ? `*${badges.join('  ·  ')}*` : '';
  }

  /** One row per active buff, or a single "none" row. */
  private formatActiveBuffs(user: User): string[] {
    const now = Date.now();
    const buffs = (user.activeBuffs || []).filter(b => b.expiresAt === 0 || b.expiresAt > now);
    if (buffs.length === 0) return ['_none_'];

    const names: Record<string, string> = {
      vip_role: 'VIP',
      legend_role: 'Legend',
      daily_bonus: 'Daily+',
      xp_boost: 'XP x2',
      lucky_charm: 'Luck+',
      income_boost: 'Income+',
      cooldown_bypass: 'CD-50%',
      premium_pass: 'VIP Pass',
      bank_interest: 'Bank+',
      badge_rich: 'Rich',
      badge_lucky: 'Lucky',
      badge_pro: 'Pro',
    };

    return buffs.map(
      buff => `${names[buff.buffId] ?? buff.buffId}${this.formatBuffDuration(buff.expiresAt, now)}`,
    );
  }

  private formatBuffDuration(expiresAt: number, now: number): string {
    if (expiresAt === 0) return '  _permanent_';
    const remaining = expiresAt - now;
    if (remaining > DAY_MS) return `  _${Math.floor(remaining / DAY_MS)}d_`;
    if (remaining > HOUR_MS) return `  _${Math.floor(remaining / HOUR_MS)}h_`;
    return `  _${Math.max(1, Math.floor(remaining / MINUTE_MS))}m_`;
  }
}

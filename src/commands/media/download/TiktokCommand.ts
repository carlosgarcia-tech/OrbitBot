/**
 * TiktokCommand.ts
 *
 * media command `tiktok` — Download TikTok videos without watermark
 * Usage: !tiktok <URL> [calidad]
 *
 * Photo slideshows are detected from tikwm metadata and sent as still images.
 *
 * @author **Carlos G**
 */

import { errorMessage } from '@/utils/errors.js';
import { Command } from '../../Command.js';
import { CommandCategory, type MessageContext } from '@/types/index.js';
import { logError } from '@/utils/logger.js';
import { TikTokDownloader } from '@/services/download/TikTokDownloader.js';
import { isRight } from '@/utils/either.js';
import { MediaPreviewBase, type PreviewInfo } from './MediaPreviewBase.js';
import { sendImagePost } from './sendImagePost.js';

class TikTokPreview extends MediaPreviewBase {
  async send(
    ctx: MessageContext,
    info: PreviewInfo,
    status: string,
    quality: string,
    isPhoto: boolean,
    imageCount?: number,
  ): Promise<void> {
    await this.sendPreview(
      ctx,
      info,
      {
        thumbnail: info.thumbnail,
        title: info.title,
        duration: isPhoto ? undefined : info.duration,
        platform: 'tiktok',
        author: info.author,
        quality: isPhoto ? undefined : `${quality}p`,
        music: 'Original Sound',
      },
      {
        header: isPhoto ? '🖼️' : '🎬',
        quality: isPhoto ? undefined : `${quality}p`,
        extraLines: isPhoto ? [`꒰ 🖼️ ꒱ ${imageCount ?? 1} imagen(es)`] : undefined,
      },
      status,
    );
  }
}

/** Command handler for `!tiktok`: Download TikTok videos and photo slideshows. */
export class TiktokCommand extends Command {
  name = 'tiktok';
  /** Media downloads legitimately exceed the 30s default pipeline timeout. */
  timeout = 180000;
  /** Independent network downloads: safe to run concurrently. */
  parallelizable = true;
  heavy = true;
  description = 'Download TikTok videos without watermark and photo slideshows';
  category = CommandCategory.MEDIA;
  aliases = ['tt', 'tk'];
  usage = '!tiktok <URL> [calidad]';
  examples = [
    '!tiktok https://www.tiktok.com/@user/video/123456789',
    '!tiktok https://vm.tiktok.com/XXXXXXXX/',
    '!tiktok https://www.tiktok.com/@user/photo/123456789',
  ];
  cooldown = 30000;

  private downloader: TikTokDownloader;
  private preview = new TikTokPreview();

  constructor(downloader: TikTokDownloader = new TikTokDownloader()) {
    super();
    this.downloader = downloader;
  }

  async execute(ctx: MessageContext): Promise<void> {
    if (!ctx.args.length) {
      await ctx.reply(
        `˚₊· ͟͟͞͞➳ *oops, necesito el enlace de TikTok* ˚₊· ͟͟͞͞➳\n\n` +
          `✦ *!tiktok* <URL> [calidad]\n` +
          `✩ ejemplo: *!tiktok https://vm.tiktok.com/XXXXXXXX/* ✩\n` +
          `✩ calidad: 360, 480, 720, 1080 (default: 720)`,
      );
      return;
    }

    const { quality, remainingArgs } = this.downloader.getQualityFromArgs(ctx.args);
    const url = remainingArgs[0] || ctx.args[0];

    if (!this.downloader.isValidUrl(url)) {
      await ctx.reply(
        `˚₊· ͟͟͞͞➳ *oops, ese enlace no me sirve* ˚₊· ͟͟͞͞➳\n\n` +
          `✦ necesito un link válido de TikTok\n` +
          `✩ ejemplo: *https://www.tiktok.com/@user/video/123456789* ✩`,
      );
      return;
    }

    await ctx.react('🔍');

    try {
      const infoResult = await this.downloader.getVideoInfo(url);
      const info = infoResult._tag === 'Right' ? infoResult.right : null;
      const isPhoto = info?.type === 'photo';

      await this.preview.send(
        ctx,
        {
          title: info?.title ?? (isPhoto ? 'TikTok photo' : 'TikTok video'),
          author: info?.author ?? 'unknown',
          url,
          thumbnail: info?.thumbnailUrl,
          duration: info?.duration,
        },
        '\n> 𝙊𝙧𝙗𝙞𝙩𝘽𝙤𝙩 𝘿𝙚𝙨𝙘𝙖𝙧𝙜𝙖𝙨 🚀',
        quality,
        isPhoto,
        info?.imageCount,
      );

      await ctx.react('⏳');

      if (isPhoto) await this.downloadImages(ctx, url);
      else await this.downloadVideo(ctx, url, quality);
    } catch (error: unknown) {
      logError('[TiktokCommand] Error', error);
      await ctx.react('❌');
      await ctx.reply(`❌ Error: ${errorMessage(error)}`);
    }
  }

  /** Downloads and sends every slide of a TikTok photo post. */
  private async downloadImages(ctx: MessageContext, url: string): Promise<void> {
    const result = await this.downloader.downloadImages(url);

    if (!isRight(result)) {
      await this.fail(ctx, result.left.message);
      return;
    }

    const files = result.right.map(file => file.filePath);
    try {
      await sendImagePost(ctx, files, `🖼️ TikTok · ${files.length} imagen(es)`);
      await ctx.react('✅');
    } finally {
      for (const filePath of files) await this.downloader.cleanup(filePath);
    }
  }

  /** Downloads and sends a TikTok video. */
  private async downloadVideo(ctx: MessageContext, url: string, quality: string): Promise<void> {
    const result = await this.downloader.downloadVideo(url, quality);

    if (!isRight(result)) {
      await this.fail(ctx, result.left.message);
      return;
    }

    const filePath = result.right.filePath;
    try {
      // Stream from the file path: Baileys reads it in chunks, avoiding
      // loading the whole video into RAM.
      await ctx.sock.sendMessage(ctx.chat.jid, {
        video: { url: filePath },
        mimetype: 'video/mp4',
      });
      await ctx.react('✅');
    } finally {
      await this.downloader.cleanup(filePath);
    }
  }

  /** Reports a downloader failure with the standard prefix. */
  private async fail(ctx: MessageContext, message: string): Promise<void> {
    await ctx.react('❌');
    await ctx.reply(`❌ Download failed\n\n${message}`);
  }
}

/**
 * InstagramCommand.ts
 *
 * media command `instagram` — Download Instagram Reels, posts and stories
 * Usage: !instagram <URL>
 *
 * Image-only posts and carousels make yt-dlp fail; the downloader resolves
 * those through the public embed pages and every slide is sent as an image.
 *
 * @author **Carlos G**
 */

import { errorMessage } from '@/utils/errors.js';
import { Command } from '../../Command.js';
import { CommandCategory, type MessageContext } from '@/types/index.js';
import { logError } from '@/utils/logger.js';
import {
  InstagramDownloader,
  type InstagramMedia,
} from '@/services/download/InstagramDownloader.js';
import { isRight } from '@/utils/either.js';
import { MediaPreviewBase, type PreviewInfo } from './MediaPreviewBase.js';
import { sendImagePost } from './sendImagePost.js';

class InstagramPreview extends MediaPreviewBase {
  async send(
    ctx: MessageContext,
    info: PreviewInfo,
    status: string,
    isImage: boolean,
    imageCount?: number,
  ): Promise<void> {
    await this.sendPreview(
      ctx,
      info,
      {
        thumbnail: info.thumbnail,
        title: info.title,
        platform: 'instagram',
        author: info.author,
        duration: isImage ? undefined : '0:30',
        music: 'Original Sound',
      },
      {
        header: isImage ? '🖼️' : '🎬',
        extraLines: isImage ? [`꒰ 🖼️ ꒱ ${imageCount ?? 1} imagen(es)`] : ['⬇️ descargando...'],
      },
      status,
    );
  }
}

/** Command handler for `!instagram`: Download Instagram Reels, posts and stories. */
export class InstagramCommand extends Command {
  name = 'instagram';
  /** Media downloads legitimately exceed the 30s default pipeline timeout. */
  timeout = 180000;
  /** Independent network downloads: safe to run concurrently. */
  parallelizable = true;
  heavy = true;
  description = 'Download Instagram Reels, posts, stories and photo carousels';
  category = CommandCategory.MEDIA;
  aliases = ['ig', 'insta', 'reel'];
  usage = '!instagram <URL>';
  examples = [
    '!instagram https://www.instagram.com/reel/XXXXXXXXXX/',
    '!ig https://www.instagram.com/p/XXXXXXXXXX/',
  ];
  cooldown = 30000;

  private downloader: InstagramDownloader;
  private preview = new InstagramPreview();

  constructor(downloader: InstagramDownloader = new InstagramDownloader()) {
    super();
    this.downloader = downloader;
  }

  async execute(ctx: MessageContext): Promise<void> {
    if (!ctx.args.length) {
      await ctx.reply(
        `˚₊· ͟͟͞͞➳ *oops, necesito el enlace de Instagram* ˚₊· ͟͟͞͞➳\n\n` +
          `✦ *!instagram* <URL>\n` +
          `✩ ejemplo: *!instagram https://www.instagram.com/reel/XXXXXXXXXX/* ✩`,
      );
      return;
    }

    const url = ctx.args[0];

    if (!this.downloader.isValidUrl(url)) {
      await ctx.reply(
        `˚₊· ͟͟͞͞➳ *oops, ese enlace no me sirve* ˚₊· ͟͟͞͞➳\n\n` +
          `✦ necesito un link válido de Instagram\n` +
          `✩ acepto: */reel/*, */p/*, */tv/*, */stories/* ✩`,
      );
      return;
    }

    await ctx.react('🔍');

    try {
      const infoResult = await this.downloader.getMediaInfo(url);
      const info = infoResult._tag === 'Right' ? infoResult.right : null;
      const isImage = info?.type === 'image';

      await this.preview.send(
        ctx,
        {
          title: info?.title || 'Instagram post',
          url,
          thumbnail: info?.thumbnailUrl,
          author: info?.author,
        },
        '> 𝙊𝙧𝙗𝙞𝙩𝘽𝙤𝙩 𝘿𝙚𝙨𝙘𝙖𝙧𝙜𝙖𝙨 🚀',
        isImage,
        info?.imageUrls?.length,
      );

      await ctx.react('⏳');

      if (isImage) await this.downloadImages(ctx, info);
      else await this.downloadVideo(ctx, url);
    } catch (error: unknown) {
      logError('[InstagramCommand] Error', error);
      await ctx.react('❌');
      await ctx.reply(`❌ Error: ${errorMessage(error)}`);
    }
  }

  /** Downloads and sends every slide of a photo post. */
  private async downloadImages(ctx: MessageContext, info: InstagramMedia | null): Promise<void> {
    const result = await this.downloader.downloadImages(info?.imageUrls ?? []);

    if (!isRight(result)) {
      await this.fail(ctx, result.left.message);
      return;
    }

    const files = result.right.map(file => file.filePath);
    try {
      await sendImagePost(ctx, files, `🖼️ Instagram · ${files.length} imagen(es)`);
      await ctx.react('✅');
    } finally {
      for (const filePath of files) await this.downloader.cleanup(filePath);
    }
  }

  /** Downloads and sends a video post. */
  private async downloadVideo(ctx: MessageContext, url: string): Promise<void> {
    const result = await this.downloader.downloadVideo(url);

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

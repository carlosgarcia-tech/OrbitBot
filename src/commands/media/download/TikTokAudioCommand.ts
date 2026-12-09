/**
 * TikTokAudioCommand.ts
 *
 * media command `ttmp3` — Download TikTok audio as MP3.
 * Usage: !ttmp3 <URL>
 *
 * The primary route is tikwm's `data.music`, which avoids TikTok's 403 on
 * yt-dlp; the downloader falls back to `yt-dlp -x` behind the same guard as
 * video downloads.
 *
 * @author **Carlos G**
 * @github carlosgarcia-tech
 * @tiktok carlos.grcia0
 * @instagram carlos.gxv
 * @created 2026-03-16
 */

import { Command } from '../../Command.js';
import { CommandCategory, type MessageContext } from '@/types/index.js';
import { errorMessage } from '@/utils/errors.js';
import { logError } from '@/utils/logger.js';
import { isRight } from '@/utils/either.js';
import { safeMediaFileName } from '@/utils/mediaFilename.js';
import { TikTokDownloader } from '@/services/download/TikTokDownloader.js';
import { MediaPreviewBase, type PreviewInfo } from './MediaPreviewBase.js';

/** Only the one method the command needs, so tests can pass a stub. */
interface TikTokAudioPreview {
  send(ctx: MessageContext, info: PreviewInfo, status: string): Promise<void>;
}

/** Preview card for audio downloads: same card, `AUDIO` quality label. */
class TikTokAudioCard extends MediaPreviewBase implements TikTokAudioPreview {
  /**
   * @param ctx Message context.
   * @param info Metadata resolved by the downloader.
   * @param status Footer status line.
   */
  async send(ctx: MessageContext, info: PreviewInfo, status: string): Promise<void> {
    await this.sendPreview(
      ctx,
      info,
      {
        thumbnail: info.thumbnail,
        title: info.title,
        duration: info.duration,
        platform: 'tiktok',
        author: info.author,
        quality: 'AUDIO',
        music: 'Original Sound',
      },
      { header: '✦ ˚₊· 𝙏𝙞𝙠𝙏𝙤𝙠 𝘼𝙪𝙙𝙞𝙤 ·₊˚ ✦', quality: 'AUDIO' },
      status,
    );
  }
}

/** Command handler for `!ttmp3`: Download TikTok audio as MP3. */
export class TikTokAudioCommand extends Command {
  name = 'ttmp3';
  /** Media downloads legitimately exceed the 30s default pipeline timeout. */
  timeout = 180000;
  /** Independent network downloads: safe to run concurrently. */
  parallelizable = true;
  heavy = true;
  description = 'Download TikTok audio as MP3';
  category = CommandCategory.MEDIA;
  aliases = ['ttaudio', 'tiktokmp3'];
  usage = '!ttmp3 <URL>';
  examples = [
    '!ttmp3 https://www.tiktok.com/@user/video/123456789',
    '!ttmp3 https://vm.tiktok.com/XXXXXXXX/',
  ];
  cooldown = 30000;

  private readonly downloader: TikTokDownloader;
  private readonly preview: TikTokAudioPreview;

  /**
   * @param downloader Service that resolves and downloads the audio.
   * @param preview Preview card renderer (injectable for tests).
   */
  constructor(
    downloader: TikTokDownloader = new TikTokDownloader(),
    preview: TikTokAudioPreview = new TikTokAudioCard(),
  ) {
    super();
    this.downloader = downloader;
    this.preview = preview;
  }

  async execute(ctx: MessageContext): Promise<void> {
    if (!ctx.args.length) {
      await ctx.reply(
        `˚₊· ͟͟͞͞➳ *oops, necesito el enlace de TikTok* ˚₊· ͟͟͞͞➳\n\n` +
          `✦ *!ttmp3* <URL>\n` +
          `✩ ejemplo: *!ttmp3 https://vm.tiktok.com/XXXXXXXX/* ✩\n` +
          `✩ descarga solo el audio, en MP3`,
      );
      return;
    }

    const url = ctx.args[0];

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

      await this.preview.send(
        ctx,
        {
          title: info?.title ?? 'TikTok audio',
          author: info?.author ?? 'unknown',
          url,
          thumbnail: info?.thumbnailUrl,
          duration: info?.duration,
        },
        '> 𝙊𝙧𝙗𝙞𝙩𝘽𝙤𝙩 𝘿𝙚𝙨𝙘𝙖𝙧𝙜𝙖𝙨 🚀',
      );

      await ctx.react('⏳');

      const result = await this.downloader.downloadAudio(url);

      if (!isRight(result)) {
        await ctx.react('❌');
        await ctx.reply(`❌ Download failed\n\n${result.left.message}`);
        return;
      }

      const filePath = result.right.filePath;
      try {
        // Stream from the file path: Baileys reads it in chunks, avoiding
        // loading the whole MP3 into RAM.
        await ctx.sock.sendMessage(ctx.chat.jid, {
          audio: { url: filePath },
          mimetype: 'audio/mpeg',
          fileName: safeMediaFileName(info?.title ?? 'tiktok-audio', 'mp3'),
        });
        await ctx.react('✅');
      } finally {
        await this.downloader.cleanup(filePath);
      }
    } catch (error: unknown) {
      logError('[TikTokAudioCommand] Error', error);
      await ctx.react('❌');
      await ctx.reply(`❌ Error: ${errorMessage(error)}`);
    }
  }
}

/**
 * AudioExtractCommand.ts
 *
 * media command `audio` — Extract the MP3 track of a WhatsApp video.
 * Usage: !audio (replying to a video) | video with the text `!audio`
 *
 * The video is downloaded from the cached original (quoted stubs arrive
 * without CDN URLs) and ffmpeg drops the video stream, keeping the audio.
 *
 * @author **Carlos G**
 * @github carlosgarcia-tech
 * @tiktok carlos.grcia0
 * @instagram carlos.gxv
 * @created 2026-03-16
 */

import { Command } from '../Command.js';
import { CommandCategory, type MessageContext } from '@/types/index.js';
import { errorMessage } from '@/utils/errors.js';
import { logError } from '@/utils/logger.js';
import { ConverterService } from '@/services/media/ConverterService.js';
import {
  downloadMediaSource,
  quotedContent,
  type MediaSource,
} from '@/services/media/QuotedMedia.js';

/** Command handler for `!audio`: extract audio from a video as MP3. */
export class AudioExtractCommand extends Command {
  name = 'audio';
  description = 'Extrae el audio de un video de WhatsApp como MP3';
  category = CommandCategory.MEDIA;
  aliases = ['toaudio', 'getaudio', 'extraeraudio'];
  usage = '!audio <responde a un video con sonido>';
  examples = ['!audio', 'video con el texto !audio'];
  timeout = 120_000;
  heavy = true;
  cooldown = 10000;

  private readonly converter: Pick<ConverterService, 'extractAudioFromVideo'>;

  /**
   * @param converter Media converter (injectable for tests).
   */
  constructor(converter: Pick<ConverterService, 'extractAudioFromVideo'> = new ConverterService()) {
    super();
    this.converter = converter;
  }

  async execute(ctx: MessageContext): Promise<void> {
    const source = this.videoSource(ctx);
    if (!source) {
      await ctx.reply(
        `🎧 *Extraer audio de un video*\n\n` +
          `✦ responde a un *video con sonido* con *!${this.name}*\n` +
          `✦ o manda el video con *!${this.name}* de texto`,
      );
      return;
    }

    await ctx.react('⏳');

    try {
      const video = await downloadMediaSource(ctx, source);
      const audio = await this.converter.extractAudioFromVideo(video, 'mp3');

      await ctx.sock.sendMessage(ctx.chat.jid, {
        audio,
        mimetype: 'audio/mpeg',
        fileName: 'audio.mp3',
      });
      await ctx.react('✅');
    } catch (error) {
      logError('[AudioExtractCommand] Error', error);
      await ctx.react('❌');
      await ctx.reply(
        `❌ No pude extraer el audio (¿el video tiene sonido?): ${errorMessage(error)}`,
      );
    }
  }

  /**
   * Finds the video to process: the quoted one first, then a video sent with
   * the command as its caption.
   *
   * @param ctx Message context.
   * @returns The video media source, or null when there is no video.
   */
  private videoSource(ctx: MessageContext): MediaSource | null {
    if (ctx.quoted?.videoMessage) {
      return { id: ctx.quotedMessageId, content: quotedContent(ctx) };
    }
    if (ctx.message.message?.videoMessage) return { message: ctx.message };
    return null;
  }
}

/**
 * TTSCommand.ts
 *
 * Comando `tts` (FUN): convierte texto a una nota de voz entendiendo
 * Spanglish. La normalización, la detección de idioma y la síntesis viven en
 * `TTSService`; el comando solo valida la entrada y envía el audio.
 *
 * Uso: !tts <texto>
 *
 * @author **Carlos G**
 */

import { Command } from '../Command.js';
import { env } from '@/config/env.js';
import { logError } from '@/utils/logger.js';
import {
  CommandCategory,
  CommandContext,
  PermissionLevel,
  type MessageContext,
} from '@/types/index.js';
import { normalizeText } from '@/services/external/tts/ttsText.js';
import { ttsService, type TTSService } from '@/services/external/TTSService.js';

/** Command handler for `!tts`: Converts text to speech. */
export class TTSCommand extends Command {
  name = 'tts';
  /** Síntesis neural + transcodificación ffmpeg en enlace lento. */
  timeout = 180000;
  /** Downloads and ffmpeg get their own small lane. */
  heavy = true;
  description = 'Convierte texto a voz (entiende español e inglés)';
  category = CommandCategory.FUN;
  aliases = ['speak', 'say', 'hablar', 'ttsvoz'];
  cooldown = 15000;
  contexts = [CommandContext.BOTH];
  usage = '!tts <texto>';
  examples = ['!tts Hola mundo', '!tts Orbit es genial', '!tts Bro eso estuvo shi, no manches'];
  permissions = { user: [PermissionLevel.USER], bot: [] };

  constructor(private readonly service: Pick<TTSService, 'synthesize'> = ttsService) {
    super();
  }

  async execute(ctx: MessageContext): Promise<void> {
    const text = ctx.args?.join(' ').trim();
    const maxLength = env.TTS_MAX_TEXT_LENGTH;

    if (!text) {
      await ctx.reply('✍️ *Uso:* !tts <texto>\n_Ejemplo: !tts Hola Orbit_');
      return;
    }

    // Se mide el texto normalizado: links y emojis no gastan cupo.
    const normalized = normalizeText(text);
    if (!normalized) {
      await ctx.reply('❌ No hay nada que leer en ese texto (solo links o emojis).');
      return;
    }

    if (normalized.length > maxLength) {
      await ctx.reply(
        `❌ El texto es muy largo (${normalized.length}/${maxLength} caracteres después de limpiar links y emojis).`,
      );
      return;
    }

    await ctx.react('🔊');

    try {
      const audioBuffer = await this.service.synthesize(text);

      await ctx.sock.sendMessage(ctx.chat.jid, {
        audio: audioBuffer,
        // Voice notes must be OGG/Opus; an mp3 ptt is dropped silently.
        mimetype: 'audio/ogg; codecs=opus',
        ptt: true,
      });

      await ctx.react('✅');
    } catch (error) {
      logError('[TTSCommand]', error);
      await ctx.react('❌');
      await ctx.reply('❌ No pude convertir el texto a voz. Intenta de nuevo.');
    }
  }
}

/**
 * TextMakerBase.ts
 *
 * OrbitBot commands module exposing `TextMakerBase`.
 *
 * @author **Carlos G**
 */

import { ephotoService } from '@/services/external/EphotoService.js';
import { logError } from '@/utils/logger.js';
import type { MessageContext } from '@/types/index.js';

const BOT_CAPTION = 'OrbitBot';

export class TextMakerBase {
  async generateImage(pageUrl: string, text: string): Promise<string> {
    try {
      const result = await ephotoService.generate(pageUrl, text);
      if (!result.image) {
        throw new Error('No image URL received from the API');
      }
      return result.image;
    } catch (error) {
      logError('[TextMakerBase]', error);
      throw error;
    }
  }

  async sendImage(ctx: MessageContext, pageUrl: string, text: string): Promise<void> {
    const imageUrl = await this.generateImage(pageUrl, text);
    await ctx.sock.sendMessage(ctx.chat.jid, {
      image: { url: imageUrl },
      caption: BOT_CAPTION,
    });
  }
}

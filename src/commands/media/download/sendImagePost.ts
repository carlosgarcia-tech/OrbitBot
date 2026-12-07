/**
 * sendImagePost.ts
 *
 * Sends a downloaded photo carousel one image at a time. WhatsApp has no
 * reliable album API through Baileys, so the caption goes on the first image
 * and the rest follow cleanly.
 *
 * @author **Carlos G**
 * @created 2026-12-07
 */

import type { MessageContext } from '@/types/index.js';
import { logger } from '@/utils/logger.js';

/**
 * Sends every file as an image message.
 *
 * @param ctx Command context that owns the destination chat.
 * @param filePaths Local image files, in slide order.
 * @param caption Caption shown under the first image.
 * @returns How many images were sent.
 */
export async function sendImagePost(
  ctx: MessageContext,
  filePaths: string[],
  caption: string,
): Promise<number> {
  for (const [index, filePath] of filePaths.entries()) {
    await ctx.sock.sendMessage(ctx.chat.jid, {
      image: { url: filePath },
      caption: index === 0 ? caption : undefined,
    });
  }

  logger.debug(`[image-post] enviadas ${filePaths.length} imagen(es)`);
  return filePaths.length;
}

/**
 * messageText.ts
 *
 * Single source of truth for reading the text of a message body.
 *
 * WhatsApp delivers plain text as `conversation` or `extendedTextMessage`,
 * and text typed alongside a photo or video as a caption on that media. Any
 * caller that decides something from the text (command parsing, concurrency
 * lane, logs) must read all four, or media-caption commands get classified
 * as if they had no text at all.
 *
 * @author **Carlos G**
 */

import type { proto } from 'baileys';

/**
 * Text or caption carried by a WhatsApp message body.
 *
 * @param message Message body from `WAMessage.message` or a quoted stub.
 * @returns The text, or an empty string when the message has none.
 */
export function extractMessageText(message?: proto.IMessage | null): string {
  if (!message) return '';
  return (
    message.conversation ||
    message.extendedTextMessage?.text ||
    message.imageMessage?.caption ||
    message.videoMessage?.caption ||
    ''
  );
}

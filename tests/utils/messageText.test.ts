/**
 * messageText.test.ts
 *
 * Pins the four places a WhatsApp message can carry text, plus the empty
 * cases: command parsing and the concurrency lane both depend on it.
 */

import { describe, it, expect } from 'vitest';
import type { proto } from 'baileys';
import { extractMessageText } from '@/utils/messageText.js';

describe('extractMessageText', () => {
  it('reads plain conversation text', () => {
    expect(extractMessageText({ conversation: '!saudio' } as proto.IMessage)).toBe('!saudio');
  });

  it('reads extended text messages', () => {
    expect(
      extractMessageText({ extendedTextMessage: { text: '!sticker' } } as proto.IMessage),
    ).toBe('!sticker');
  });

  it('reads an image caption', () => {
    expect(extractMessageText({ imageMessage: { caption: '!saudio' } } as proto.IMessage)).toBe(
      '!saudio',
    );
  });

  it('reads a video caption', () => {
    expect(extractMessageText({ videoMessage: { caption: '!saudio' } } as proto.IMessage)).toBe(
      '!saudio',
    );
  });

  it('returns an empty string for a message without text or media caption', () => {
    expect(extractMessageText({ imageMessage: {} } as proto.IMessage)).toBe('');
    expect(extractMessageText({} as proto.IMessage)).toBe('');
    expect(extractMessageText(undefined)).toBe('');
    expect(extractMessageText(null)).toBe('');
  });

  it('prefers the first populated field', () => {
    expect(
      extractMessageText({
        conversation: 'plain',
        extendedTextMessage: { text: 'extended' },
      } as proto.IMessage),
    ).toBe('plain');
  });
});

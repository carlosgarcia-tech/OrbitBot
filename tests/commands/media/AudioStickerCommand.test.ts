/**
 * AudioStickerCommand.test.ts
 *
 * Pins the two supported flows (`!saudio` on a quoted video, and a direct
 * image/video replying to a voice note), the instruction reply for everything
 * else, and the fallback path used while Baileys lacks the native format.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  createAudioSticker: vi.fn(),
  addExif: vi.fn(),
  supports: vi.fn(),
  sendNative: vi.fn(),
  sendFallback: vi.fn(),
  download: vi.fn(),
  warn: vi.fn(),
}));

vi.mock('baileys', () => ({ downloadMediaMessage: mocks.download }));

vi.mock('@/utils/logger.js', () => ({
  logError: vi.fn(),
  logger: { warn: mocks.warn, debug: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

vi.mock('@/services/media/StickerService.js', () => ({
  StickerService: class {
    createAudioSticker = mocks.createAudioSticker;
    addExif = mocks.addExif;
  },
}));

vi.mock('@/services/media/AudioStickerSender.js', () => ({
  supportsAudioSticker: mocks.supports,
  sendAudioSticker: mocks.sendNative,
  sendAudioStickerFallback: mocks.sendFallback,
}));

import { AudioStickerCommand } from '@/commands/media/AudioStickerCommand.js';
import { STICKER_BRANDING } from '@/utils/stickerBranding.js';
import { mediaMessageCache } from '@/services/media/MediaMessageCache.js';
import type { MessageContext } from '@/types/index.js';

const VISUAL = Buffer.from('visual');
const AUDIO = Buffer.from('audio');
const EXIF_STICKER = Buffer.from('exif-sticker');

const createCtx = (overrides: Partial<Record<string, unknown>> = {}): MessageContext =>
  ({
    message: {
      key: { id: 'm1', remoteJid: 'chat@g.us', fromMe: false },
      message: { imageMessage: { mimetype: 'image/jpeg' } },
    },
    quoted: undefined,
    quotedMessageId: undefined,
    quotedParticipant: undefined,
    chat: { jid: 'chat@g.us', isGroup: true },
    sock: { sendMessage: vi.fn().mockResolvedValue(undefined) },
    reply: vi.fn().mockResolvedValue(undefined),
    react: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }) as unknown as MessageContext;

/** Flow A: `!saudio` replying to a video (audio comes from the video). */
const quotedVideoCtx = (overrides: Partial<Record<string, unknown>> = {}): MessageContext =>
  createCtx({
    message: {
      key: { id: 'm1', remoteJid: 'chat@g.us', fromMe: false },
      message: { extendedTextMessage: { text: '!saudio' } },
    },
    quoted: { videoMessage: { mimetype: 'video/mp4' } },
    quotedMessageId: 'Q1',
    quotedParticipant: 'x@s.whatsapp.net',
    ...overrides,
  });

describe('AudioStickerCommand', () => {
  let command: AudioStickerCommand;

  beforeEach(() => {
    vi.clearAllMocks();
    mediaMessageCache.clear();
    command = new AudioStickerCommand();

    mocks.createAudioSticker.mockResolvedValue({ sticker: Buffer.from('raw'), audio: AUDIO });
    mocks.addExif.mockResolvedValue(EXIF_STICKER);
    mocks.supports.mockReturnValue(true);
    mocks.download.mockImplementation(async (msg: { message?: Record<string, unknown> }) =>
      msg.message?.audioMessage ? AUDIO : VISUAL,
    );
  });

  it('explains the two flows when there is no visual media', async () => {
    const ctx = createCtx({
      message: {
        key: { id: 'm1', remoteJid: 'chat@g.us' },
        message: { extendedTextMessage: { text: '!saudio' } },
      },
    });

    await command.execute(ctx);

    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('responde a un *video'));
    expect(ctx.react).not.toHaveBeenCalled();
    expect(mocks.createAudioSticker).not.toHaveBeenCalled();
  });

  it('takes both visual and audio from a quoted video', async () => {
    const ctx = createCtx({
      message: {
        key: { id: 'm1', remoteJid: 'chat@g.us' },
        message: { extendedTextMessage: { text: '!saudio' } },
      },
      quoted: { videoMessage: { mimetype: 'video/mp4' } },
      quotedMessageId: 'Q1',
      quotedParticipant: 'x@s.whatsapp.net',
    });

    await command.execute(ctx);

    expect(mocks.download).toHaveBeenCalledTimes(1);
    expect(mocks.createAudioSticker).toHaveBeenCalledWith(
      expect.objectContaining({ visual: VISUAL, audio: undefined }),
    );
  });

  it('combines a direct image with a quoted voice note', async () => {
    const audioOriginal = {
      key: { id: 'Q-AUD', remoteJid: 'chat@g.us', fromMe: false },
      message: { audioMessage: { url: 'https://mmg.whatsapp.net/a', mediaKey: Buffer.from('k') } },
    };
    mediaMessageCache.put(audioOriginal as never);

    const ctx = createCtx({
      quoted: { audioMessage: { mimetype: 'audio/ogg' } },
      quotedMessageId: 'Q-AUD',
      quotedParticipant: 'x@s.whatsapp.net',
    });

    await command.execute(ctx);

    expect(mocks.download.mock.calls[0]?.[0]).toBe(ctx.message);
    expect(mocks.download.mock.calls[1]?.[0]).toBe(audioOriginal);
    expect(mocks.createAudioSticker).toHaveBeenCalledWith({ visual: VISUAL, audio: AUDIO });
  });

  it('combines a quoted image with the audio it cites', async () => {
    const audioOriginal = {
      key: { id: 'Q-AUD', remoteJid: 'chat@g.us', fromMe: false },
      message: { audioMessage: { url: 'https://mmg.whatsapp.net/a', mediaKey: Buffer.from('k') } },
    };
    const imageOriginal = {
      key: { id: 'Q-IMG', remoteJid: 'chat@g.us', fromMe: false },
      message: {
        imageMessage: {
          mimetype: 'image/jpeg',
          contextInfo: {
            stanzaId: 'Q-AUD',
            participant: 'x@s.whatsapp.net',
            quotedMessage: audioOriginal.message,
          },
        },
      },
    };
    mediaMessageCache.put(audioOriginal as never);
    mediaMessageCache.put(imageOriginal as never);

    const ctx = createCtx({
      message: {
        key: { id: 'm1', remoteJid: 'chat@g.us', fromMe: false },
        message: { extendedTextMessage: { text: '!saudio' } },
      },
      quoted: imageOriginal.message,
      quotedMessageId: 'Q-IMG',
      quotedParticipant: 'x@s.whatsapp.net',
    });

    await command.execute(ctx);

    expect(mocks.download.mock.calls[0]?.[0]).toBe(imageOriginal);
    expect(mocks.download.mock.calls[1]?.[0]).toBe(audioOriginal);
    expect(mocks.createAudioSticker).toHaveBeenCalledWith({ visual: VISUAL, audio: AUDIO });
  });

  it('combines a quoted audio with the image it cites', async () => {
    const imageOriginal = {
      key: { id: 'Q-IMG', remoteJid: 'chat@g.us', fromMe: false },
      message: { imageMessage: { url: 'https://mmg.whatsapp.net/i', mediaKey: Buffer.from('k') } },
    };
    const audioOriginal = {
      key: { id: 'Q-AUD', remoteJid: 'chat@g.us', fromMe: false },
      message: {
        audioMessage: {
          mimetype: 'audio/ogg',
          contextInfo: {
            stanzaId: 'Q-IMG',
            participant: 'x@s.whatsapp.net',
            quotedMessage: imageOriginal.message,
          },
        },
      },
    };
    mediaMessageCache.put(imageOriginal as never);
    mediaMessageCache.put(audioOriginal as never);

    const ctx = createCtx({
      message: {
        key: { id: 'm1', remoteJid: 'chat@g.us', fromMe: false },
        message: { extendedTextMessage: { text: '!saudio' } },
      },
      quoted: audioOriginal.message,
      quotedMessageId: 'Q-AUD',
      quotedParticipant: 'x@s.whatsapp.net',
    });

    await command.execute(ctx);

    expect(mocks.download.mock.calls[0]?.[0]).toBe(imageOriginal);
    expect(mocks.download.mock.calls[1]?.[0]).toBe(audioOriginal);
    expect(mocks.createAudioSticker).toHaveBeenCalledWith({ visual: VISUAL, audio: AUDIO });
  });

  it('combines a quoted audio with the sticker it cites', async () => {
    const stickerOriginal = {
      key: { id: 'Q-STK', remoteJid: 'chat@g.us', fromMe: false },
      message: {
        stickerMessage: { url: 'https://mmg.whatsapp.net/s', mediaKey: Buffer.from('k') },
      },
    };
    const audioOriginal = {
      key: { id: 'Q-AUD', remoteJid: 'chat@g.us', fromMe: false },
      message: {
        audioMessage: {
          mimetype: 'audio/ogg',
          contextInfo: {
            stanzaId: 'Q-STK',
            participant: 'x@s.whatsapp.net',
            quotedMessage: stickerOriginal.message,
          },
        },
      },
    };
    mediaMessageCache.put(stickerOriginal as never);
    mediaMessageCache.put(audioOriginal as never);

    const ctx = createCtx({
      message: {
        key: { id: 'm1', remoteJid: 'chat@g.us', fromMe: false },
        message: { extendedTextMessage: { text: '!saudio' } },
      },
      quoted: audioOriginal.message,
      quotedMessageId: 'Q-AUD',
      quotedParticipant: 'x@s.whatsapp.net',
    });

    await command.execute(ctx);

    expect(mocks.download.mock.calls[0]?.[0]).toBe(stickerOriginal);
    expect(mocks.download.mock.calls[1]?.[0]).toBe(audioOriginal);
    expect(mocks.createAudioSticker).toHaveBeenCalledWith({ visual: VISUAL, audio: AUDIO });
  });

  it('combines a quoted sticker with the audio it cites', async () => {
    const audioOriginal = {
      key: { id: 'Q-AUD', remoteJid: 'chat@g.us', fromMe: false },
      message: { audioMessage: { url: 'https://mmg.whatsapp.net/a', mediaKey: Buffer.from('k') } },
    };
    const stickerOriginal = {
      key: { id: 'Q-STK', remoteJid: 'chat@g.us', fromMe: false },
      message: {
        stickerMessage: {
          mimetype: 'image/webp',
          contextInfo: {
            stanzaId: 'Q-AUD',
            participant: 'x@s.whatsapp.net',
            quotedMessage: audioOriginal.message,
          },
        },
      },
    };
    mediaMessageCache.put(audioOriginal as never);
    mediaMessageCache.put(stickerOriginal as never);

    const ctx = createCtx({
      message: {
        key: { id: 'm1', remoteJid: 'chat@g.us', fromMe: false },
        message: { extendedTextMessage: { text: '!saudio' } },
      },
      quoted: stickerOriginal.message,
      quotedMessageId: 'Q-STK',
      quotedParticipant: 'x@s.whatsapp.net',
    });

    await command.execute(ctx);

    expect(mocks.download.mock.calls[0]?.[0]).toBe(stickerOriginal);
    expect(mocks.download.mock.calls[1]?.[0]).toBe(audioOriginal);
    expect(mocks.createAudioSticker).toHaveBeenCalledWith({ visual: VISUAL, audio: AUDIO });
  });

  it('asks for an audio when a quoted sticker has none to cite', async () => {
    const ctx = createCtx({
      message: {
        key: { id: 'm1', remoteJid: 'chat@g.us', fromMe: false },
        message: { extendedTextMessage: { text: '!saudio' } },
      },
      quoted: { stickerMessage: { mimetype: 'image/webp' } },
      quotedMessageId: 'Q-STK',
    });

    await command.execute(ctx);

    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('sticker no trae audio'));
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it('refuses a sticker that already carries its own audio', async () => {
    const ctx = createCtx({
      message: {
        key: { id: 'm1', remoteJid: 'chat@g.us', fromMe: false },
        message: { extendedTextMessage: { text: '!saudio' } },
      },
      quoted: { audioStickerMessage: { message: { stickerMessage: { mimetype: 'image/webp' } } } },
      quotedMessageId: 'Q-AS',
    });

    await command.execute(ctx);

    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('ya trae su propio audio'));
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it('asks for an audio when a quoted image has none to cite', async () => {
    const ctx = createCtx({
      message: {
        key: { id: 'm1', remoteJid: 'chat@g.us', fromMe: false },
        message: { extendedTextMessage: { text: '!saudio' } },
      },
      quoted: { imageMessage: { mimetype: 'image/jpeg' } },
      quotedMessageId: 'Q-IMG',
    });

    await command.execute(ctx);

    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('no trae audio'));
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it('asks for instructions when the quoted message is not audio', async () => {
    const ctx = createCtx({
      quoted: { extendedTextMessage: { text: 'hola' } },
      quotedMessageId: 'Q2',
    });

    await command.execute(ctx);

    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('responde a un *video'));
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it('tells the user when the source has no audio', async () => {
    mocks.createAudioSticker.mockRejectedValue(new Error('NO_AUDIO'));
    const ctx = quotedVideoCtx();

    await command.execute(ctx);

    expect(ctx.react).toHaveBeenCalledWith('❌');
    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('no tiene audio'));
  });

  it('tells the user when the result is too heavy', async () => {
    mocks.createAudioSticker.mockRejectedValue(new Error('AUDIO_STICKER_TOO_BIG'));
    const ctx = quotedVideoCtx();

    await command.execute(ctx);

    expect(ctx.react).toHaveBeenCalledWith('❌');
    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('muy pesado'));
  });

  it('falls back and warns when Baileys lacks native support', async () => {
    mocks.supports.mockReturnValue(false);
    const ctx = quotedVideoCtx();

    await command.execute(ctx);

    expect(mocks.sendFallback).toHaveBeenCalledTimes(1);
    expect(mocks.sendNative).not.toHaveBeenCalled();
    expect(mocks.warn).toHaveBeenCalled();
  });

  it('falls back when the native relay fails', async () => {
    mocks.sendNative.mockRejectedValue(new Error('upload failed'));
    const ctx = quotedVideoCtx();

    await command.execute(ctx);

    expect(mocks.sendFallback).toHaveBeenCalledTimes(1);
    expect(ctx.react).toHaveBeenCalledWith('✅');
    expect(ctx.react).not.toHaveBeenCalledWith('❌');
  });

  it('reacts pending then success and brands only the sticker', async () => {
    const ctx = quotedVideoCtx();

    await command.execute(ctx);

    expect(ctx.react).toHaveBeenNthCalledWith(1, '⏳');
    expect(ctx.react).toHaveBeenNthCalledWith(2, '✅');
    expect(mocks.addExif).toHaveBeenCalledWith(
      Buffer.from('raw'),
      STICKER_BRANDING.packname,
      STICKER_BRANDING.author,
    );

    const parts = mocks.sendNative.mock.calls[0]?.[2] as { sticker: Buffer; audio: Buffer };
    expect(parts.sticker).toBe(EXIF_STICKER);
    expect(parts.audio).toBe(AUDIO);
  });
});

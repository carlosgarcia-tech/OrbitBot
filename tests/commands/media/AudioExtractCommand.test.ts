/**
 * AudioExtractCommand.test.ts
 *
 * Pins the `!audio` flow: quoted video (cache-first), direct video with the
 * command as caption, instructions for anything else and the error path.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ download: vi.fn() }));

vi.mock('baileys', () => ({ downloadMediaMessage: mocks.download }));

vi.mock('@/utils/logger.js', () => ({
  logError: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { AudioExtractCommand } from '@/commands/media/AudioExtractCommand.js';
import { mediaMessageCache } from '@/services/media/MediaMessageCache.js';
import type { MessageContext } from '@/types/index.js';

const VIDEO = Buffer.from('video-bytes');
const MP3 = Buffer.from('mp3-bytes');

type ExtractAudio = (buffer: Buffer, format?: 'mp3' | 'ogg') => Promise<Buffer>;

const createCtx = (overrides: Partial<Record<string, unknown>> = {}): MessageContext =>
  ({
    message: {
      key: { id: 'm1', remoteJid: 'chat@g.us', fromMe: false },
      message: { extendedTextMessage: { text: '!audio' } },
    },
    quoted: undefined,
    quotedMessageId: undefined,
    chat: { jid: 'chat@g.us', isGroup: true },
    sock: { sendMessage: vi.fn().mockResolvedValue(undefined) },
    reply: vi.fn().mockResolvedValue(undefined),
    react: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }) as unknown as MessageContext;

describe('AudioExtractCommand', () => {
  let converter: { extractAudioFromVideo: ReturnType<typeof vi.fn<ExtractAudio>> };

  beforeEach(() => {
    vi.clearAllMocks();
    mediaMessageCache.clear();
    mocks.download.mockResolvedValue(VIDEO);
    converter = { extractAudioFromVideo: vi.fn<ExtractAudio>().mockResolvedValue(MP3) };
  });

  it('explains the flow when there is no video', async () => {
    const ctx = createCtx({ quoted: { audioMessage: { mimetype: 'audio/ogg' } } });

    await new AudioExtractCommand(converter).execute(ctx);

    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('responde a un *video'));
    expect(ctx.react).not.toHaveBeenCalled();
    expect(mocks.download).not.toHaveBeenCalled();
  });

  it('extracts the audio of a quoted video from the cached original', async () => {
    const original = {
      key: { id: 'Q1', remoteJid: 'chat@g.us', fromMe: false },
      message: { videoMessage: { url: 'https://mmg.whatsapp.net/v', mediaKey: Buffer.from('k') } },
    };
    mediaMessageCache.put(original as never);

    const ctx = createCtx({
      quoted: { videoMessage: { mimetype: 'video/mp4' } },
      quotedMessageId: 'Q1',
    });

    await new AudioExtractCommand(converter).execute(ctx);

    expect(mocks.download).toHaveBeenCalledWith(
      expect.objectContaining({ key: expect.objectContaining({ id: 'Q1' }) }),
      'buffer',
      {},
    );
    expect(converter.extractAudioFromVideo).toHaveBeenCalledWith(VIDEO, 'mp3');
    expect(ctx.sock.sendMessage).toHaveBeenCalledWith('chat@g.us', {
      audio: MP3,
      mimetype: 'audio/mpeg',
      fileName: 'audio.mp3',
    });
    expect(ctx.react).toHaveBeenCalledWith('✅');
  });

  it('uses the video sent with the command as its caption', async () => {
    const message = {
      key: { id: 'm2', remoteJid: 'chat@g.us', fromMe: false },
      message: { videoMessage: { mimetype: 'video/mp4', caption: '!audio' } },
    };
    const ctx = createCtx({ message });

    await new AudioExtractCommand(converter).execute(ctx);

    expect(mocks.download).toHaveBeenCalledWith(message, 'buffer', {});
    expect(converter.extractAudioFromVideo).toHaveBeenCalledWith(VIDEO, 'mp3');
  });

  it('reports an extraction failure without sending media', async () => {
    converter.extractAudioFromVideo.mockRejectedValueOnce(new Error('ffmpeg boom'));
    const ctx = createCtx({
      quoted: { videoMessage: { mimetype: 'video/mp4' } },
      quotedMessageId: 'Q1',
    });

    await new AudioExtractCommand(converter).execute(ctx);

    expect(ctx.react).toHaveBeenCalledWith('❌');
    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('ffmpeg boom'));
    expect(ctx.sock.sendMessage).not.toHaveBeenCalled();
  });
});

/**
 * TikTokAudioCommand.test.ts
 *
 * Pins the `!ttmp3` flow: usage, URL validation, preview + MP3 delivery and
 * the failure paths.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { left, right } from '@/utils/either.js';
import { NetworkError } from '@/utils/errors.js';
import type { MessageContext } from '@/types/index.js';
import type { TikTokDownloader } from '@/services/download/TikTokDownloader.js';
import type { PreviewInfo } from '@/commands/media/download/MediaPreviewBase.js';

vi.mock('@/utils/logger.js', () => ({
  logError: vi.fn(),
  logger: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { TikTokAudioCommand } from '@/commands/media/download/TikTokAudioCommand.js';

const URL = 'https://www.tiktok.com/@user/video/123';

type PreviewSend = (ctx: MessageContext, info: PreviewInfo, status: string) => Promise<void>;

const createCtx = (
  args: string[],
  sendMessage = vi.fn().mockResolvedValue(undefined),
): MessageContext =>
  ({
    args,
    reply: vi.fn().mockResolvedValue(undefined),
    react: vi.fn().mockResolvedValue(undefined),
    sock: { sendMessage },
    chat: { jid: 'chat@s.whatsapp.net' },
  }) as unknown as MessageContext;

/** Only the downloader methods the command calls. */
function createDownloader(overrides: Record<string, unknown> = {}): TikTokDownloader {
  return {
    isValidUrl: vi.fn(() => true),
    getVideoInfo: vi
      .fn()
      .mockResolvedValue(
        right({ title: 'Song: Name', author: 'artist', url: URL, type: 'video' as const }),
      ),
    downloadAudio: vi
      .fn()
      .mockResolvedValue(right({ filePath: '/tmp/song.mp3', size: '1.2', source: 'tikwm audio' })),
    cleanup: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as TikTokDownloader;
}

describe('TikTokAudioCommand', () => {
  let preview: { send: ReturnType<typeof vi.fn<PreviewSend>> };

  beforeEach(() => {
    preview = { send: vi.fn<PreviewSend>().mockResolvedValue(undefined) };
  });

  it('shows the usage when there is no URL', async () => {
    const downloader = createDownloader();
    const command = new TikTokAudioCommand(downloader, preview);
    const ctx = createCtx([]);

    await command.execute(ctx);

    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('<URL>'));
    expect(ctx.react).not.toHaveBeenCalled();
  });

  it('rejects links that are not TikTok', async () => {
    const downloader = createDownloader({ isValidUrl: vi.fn(() => false) });
    const command = new TikTokAudioCommand(downloader, preview);
    const ctx = createCtx(['https://example.com/song']);

    await command.execute(ctx);

    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('link válido de TikTok'));
    expect(downloader.getVideoInfo).not.toHaveBeenCalled();
  });

  it('sends the downloaded MP3 with a sanitized file name', async () => {
    const downloader = createDownloader();
    const command = new TikTokAudioCommand(downloader, preview);
    const ctx = createCtx([URL]);

    await command.execute(ctx);

    expect(preview.send).toHaveBeenCalledWith(
      ctx,
      expect.objectContaining({ title: 'Song: Name', author: 'artist', url: URL }),
      expect.any(String),
    );
    expect(ctx.sock.sendMessage).toHaveBeenCalledWith('chat@s.whatsapp.net', {
      audio: { url: '/tmp/song.mp3' },
      mimetype: 'audio/mpeg',
      fileName: 'Song_Name.mp3',
    });
    expect(ctx.react).toHaveBeenCalledWith('✅');
    expect(downloader.cleanup).toHaveBeenCalledWith('/tmp/song.mp3');
  });

  it('reports a downloader failure without sending anything', async () => {
    const downloader = createDownloader({
      downloadAudio: vi.fn().mockResolvedValue(left(new NetworkError('cdn down'))),
    });
    const command = new TikTokAudioCommand(downloader, preview);
    const ctx = createCtx([URL]);

    await command.execute(ctx);

    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('cdn down'));
    expect(ctx.react).toHaveBeenCalledWith('❌');
    expect(ctx.sock.sendMessage).not.toHaveBeenCalled();
    expect(downloader.cleanup).not.toHaveBeenCalled();
  });

  it('reports a socket failure and still cleans the temp file', async () => {
    const downloader = createDownloader();
    const command = new TikTokAudioCommand(downloader, preview);
    const sendMessage = vi.fn().mockRejectedValueOnce(new Error('socket closed'));
    const ctx = createCtx([URL], sendMessage);

    await command.execute(ctx);

    expect(ctx.react).toHaveBeenCalledWith('❌');
    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('socket closed'));
    expect(downloader.cleanup).toHaveBeenCalledWith('/tmp/song.mp3');
  });
});

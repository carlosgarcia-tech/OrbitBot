/**
 * imagePostCommands.test.ts
 *
 * Command routing for the new image path: a photo post must call the image
 * downloader and send every slide, while a video post keeps the old flow.
 *
 * @author **Carlos G**
 */

import { describe, expect, it, vi } from 'vitest';
import type { MessageContext } from '@/types/index.js';
import { right } from '@/utils/either.js';
import { InstagramCommand } from '@/commands/media/download/InstagramCommand.js';
import { TiktokCommand } from '@/commands/media/download/TiktokCommand.js';
import type { InstagramDownloader } from '@/services/download/InstagramDownloader.js';
import type { TikTokDownloader } from '@/services/download/TikTokDownloader.js';

vi.mock('@/services/creative/MediaCardService', () => ({
  MediaCardService: {
    generate: vi.fn().mockRejectedValue(new Error('card render disabled in tests')),
  },
}));

const CHAT = 'chat@s.whatsapp.net';

function context(args: string[]): MessageContext {
  return {
    args,
    chat: { jid: CHAT },
    sock: { sendMessage: vi.fn().mockResolvedValue(undefined) },
    reply: vi.fn().mockResolvedValue(undefined),
    react: vi.fn().mockResolvedValue(undefined),
  } as unknown as MessageContext;
}

/** Minimal file record returned by both downloaders. */
function file(name: string) {
  return { filePath: `/tmp/${name}`, size: '1', source: 'test' };
}

describe('InstagramCommand image posts', () => {
  it('downloads and sends every slide of a photo carousel', async () => {
    const downloader = {
      isValidUrl: () => true,
      getMediaInfo: async () =>
        right({
          title: 'Post',
          author: 'someone',
          url: 'https://www.instagram.com/p/ABC/',
          type: 'image',
          imageUrls: ['https://cdn.test/one.jpg', 'https://cdn.test/two.jpg'],
        }),
      downloadImages: vi.fn(async () => right([file('one.jpg'), file('two.jpg')])),
      downloadVideo: vi.fn(),
      cleanup: vi.fn(async () => undefined),
    } as unknown as InstagramDownloader;
    const command = new InstagramCommand(downloader);
    const ctx = context(['https://www.instagram.com/p/ABC/']);

    await command.execute(ctx);

    expect(downloader.downloadImages).toHaveBeenCalledWith([
      'https://cdn.test/one.jpg',
      'https://cdn.test/two.jpg',
    ]);
    expect(downloader.downloadVideo).not.toHaveBeenCalled();
    expect(ctx.sock.sendMessage).toHaveBeenCalledTimes(2);
    expect(ctx.sock.sendMessage).toHaveBeenNthCalledWith(1, CHAT, {
      image: { url: '/tmp/one.jpg' },
      caption: '🖼️ Instagram · 2 imagen(es)',
    });
    expect(downloader.cleanup).toHaveBeenCalledTimes(2);
    expect(ctx.react).toHaveBeenCalledWith('✅');
  });

  it('keeps the video branch for video posts', async () => {
    const downloader = {
      isValidUrl: () => true,
      getMediaInfo: async () =>
        right({
          title: 'Reel',
          author: 'someone',
          url: 'https://www.instagram.com/reel/ABC/',
          type: 'video',
        }),
      downloadImages: vi.fn(),
      downloadVideo: vi.fn(async () => right(file('reel.mp4'))),
      cleanup: vi.fn(async () => undefined),
    } as unknown as InstagramDownloader;
    const command = new InstagramCommand(downloader);
    const ctx = context(['https://www.instagram.com/reel/ABC/']);

    await command.execute(ctx);

    expect(downloader.downloadVideo).toHaveBeenCalledWith('https://www.instagram.com/reel/ABC/');
    expect(downloader.downloadImages).not.toHaveBeenCalled();
    expect(ctx.sock.sendMessage).toHaveBeenCalledWith(CHAT, {
      video: { url: '/tmp/reel.mp4' },
      mimetype: 'video/mp4',
    });
  });
});

describe('TiktokCommand photo posts', () => {
  it('downloads and sends every slide of a photo post', async () => {
    const downloader = {
      isValidUrl: () => true,
      getQualityFromArgs: () => ({ quality: '720', remainingArgs: [PHOTO_URL] }),
      getVideoInfo: async () =>
        right({
          title: 'Photos',
          author: 'someone',
          url: PHOTO_URL,
          type: 'photo',
          imageCount: 3,
        }),
      downloadImages: vi.fn(async () =>
        right([file('one.jpg'), file('two.jpg'), file('three.jpg')]),
      ),
      downloadVideo: vi.fn(),
      cleanup: vi.fn(async () => undefined),
    } as unknown as TikTokDownloader;
    const command = new TiktokCommand(downloader);
    const ctx = context([PHOTO_URL]);

    await command.execute(ctx);

    expect(downloader.downloadImages).toHaveBeenCalledWith(PHOTO_URL);
    expect(downloader.downloadVideo).not.toHaveBeenCalled();
    expect(ctx.sock.sendMessage).toHaveBeenCalledTimes(3);
    expect(ctx.sock.sendMessage).toHaveBeenNthCalledWith(1, CHAT, {
      image: { url: '/tmp/one.jpg' },
      caption: '🖼️ TikTok · 3 imagen(es)',
    });
    expect(downloader.cleanup).toHaveBeenCalledTimes(3);
  });
});

const PHOTO_URL = 'https://www.tiktok.com/@user/photo/123';

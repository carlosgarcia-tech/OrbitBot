/**
 * StickerRandomCommand.test.ts
 *
 * `!stickerrandom` used to resize with Jimp and encode with
 * wa-sticker-formatter (which pulls sharp). It now delegates to StickerHelper,
 * the same ffmpeg-only path every other sticker command uses.
 *
 * @author **Carlos G**
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StickerRandomCommand } from '@/commands/fun/StickerRandomCommand.js';
import { StickerHelper } from '@/utils/StickerHelper.js';
import type { MessageContext } from '@/types/index.js';

vi.mock('@/utils/StickerHelper.js', () => ({
  StickerHelper: {
    imageToSticker: vi.fn(),
  },
}));

const mockedImageToSticker = StickerHelper.imageToSticker as ReturnType<typeof vi.fn>;

function createCtx(): MessageContext {
  return {
    chat: { jid: 'chat@g.us', isGroup: false },
    sock: { sendMessage: vi.fn().mockResolvedValue(undefined) },
    reply: vi.fn().mockResolvedValue(undefined),
    react: vi.fn().mockResolvedValue(undefined),
  } as unknown as MessageContext;
}

describe('StickerRandomCommand', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('converts the fetched meme through the ffmpeg sticker helper', async () => {
    const meme = Buffer.from('meme');
    const sticker = Buffer.from('sticker');
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        // The optional imgflip API is down, so the local fallback list is used.
        .mockResolvedValueOnce({ ok: false })
        .mockResolvedValueOnce({ ok: true, arrayBuffer: async () => meme }),
    );
    mockedImageToSticker.mockResolvedValue(sticker);

    const ctx = createCtx();
    await new StickerRandomCommand().execute(ctx);

    expect(mockedImageToSticker).toHaveBeenCalledWith(meme);
    expect(ctx.sock.sendMessage).toHaveBeenCalledWith('chat@g.us', { sticker });
    expect(ctx.react).toHaveBeenLastCalledWith('✅');
  });

  it('reports a download failure without converting anything', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }));

    const ctx = createCtx();
    await new StickerRandomCommand().execute(ctx);

    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('No pude descargar'));
    expect(mockedImageToSticker).not.toHaveBeenCalled();
  });
});

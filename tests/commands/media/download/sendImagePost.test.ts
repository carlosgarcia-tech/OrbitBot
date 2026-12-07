/**
 * sendImagePost.test.ts
 *
 * A photo carousel is sent one image at a time; only the first message carries
 * the caption, and the helper reports how many were sent.
 *
 * @author **Carlos G**
 */

import { describe, expect, it, vi } from 'vitest';
import type { MessageContext } from '@/types/index.js';
import { sendImagePost } from '@/commands/media/download/sendImagePost.js';

function context(): MessageContext {
  return {
    sock: { sendMessage: vi.fn().mockResolvedValue(undefined) },
    chat: { jid: 'chat@s.whatsapp.net' },
  } as unknown as MessageContext;
}

describe('sendImagePost', () => {
  it('sends each file and captions only the first image', async () => {
    const ctx = context();

    const sent = await sendImagePost(ctx, ['/tmp/one.jpg', '/tmp/two.jpg'], '🖼️ 2 imágenes');

    expect(sent).toBe(2);
    const send = ctx.sock.sendMessage as unknown as ReturnType<typeof vi.fn>;
    expect(send).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenNthCalledWith(1, 'chat@s.whatsapp.net', {
      image: { url: '/tmp/one.jpg' },
      caption: '🖼️ 2 imágenes',
    });
    expect(send).toHaveBeenNthCalledWith(2, 'chat@s.whatsapp.net', {
      image: { url: '/tmp/two.jpg' },
      caption: undefined,
    });
  });

  it('does nothing for an empty carousel', async () => {
    const ctx = context();
    const sent = await sendImagePost(ctx, [], 'caption');
    expect(sent).toBe(0);
    expect(ctx.sock.sendMessage).not.toHaveBeenCalled();
  });
});

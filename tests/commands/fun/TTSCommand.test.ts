/**
 * TTSCommand.test.ts
 *
 * The command only validates input and sends the voice note; synthesis is
 * delegated to the injected service. These tests pin the user-facing limits
 * and the success/failure reactions.
 *
 * @author **Carlos G**
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '@/config/env.js';
import type { MessageContext } from '@/types/index.js';
import { TTSCommand } from '@/commands/fun/TTSCommand.js';
import { ttsService } from '@/services/external/TTSService.js';

/** Context with the minimum surface the command touches. */
function context(args: string[]): MessageContext {
  return {
    args,
    chat: { jid: 'chat@s.whatsapp.net' },
    sock: { sendMessage: vi.fn().mockResolvedValue(undefined) },
    reply: vi.fn().mockResolvedValue(undefined),
    react: vi.fn().mockResolvedValue(undefined),
  } as unknown as MessageContext;
}

describe('TTSCommand', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('shows the usage when there is no text', async () => {
    const service = { synthesize: vi.fn() };
    const ctx = context([]);

    await new TTSCommand(service).execute(ctx);

    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('!tts <texto>'));
    expect(service.synthesize).not.toHaveBeenCalled();
  });

  it('rejects text over the configured limit before synthesizing', async () => {
    const service = { synthesize: vi.fn() };
    const ctx = context(['palabra distinta '.repeat(200).trim()]);

    await new TTSCommand(service).execute(ctx);

    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('muy largo'));
    expect(service.synthesize).not.toHaveBeenCalled();
  });

  it('accepts text longer than the old 500-character cap', async () => {
    const service = { synthesize: vi.fn().mockResolvedValue(Buffer.from('ok')) };
    const ctx = context(['hola '.repeat(150).trim()]);

    await new TTSCommand(service).execute(ctx);

    expect(service.synthesize).toHaveBeenCalledOnce();
    expect(ctx.reply).not.toHaveBeenCalledWith(expect.stringContaining('muy largo'));
  });

  it('measures the limit after removing links and emojis', async () => {
    const service = { synthesize: vi.fn().mockResolvedValue(Buffer.from('ok')) };
    const link = `https://example.com/${'x'.repeat(env.TTS_MAX_TEXT_LENGTH)}`;
    const ctx = context([`hola ${link} 😀`]);

    await new TTSCommand(service).execute(ctx);

    expect(service.synthesize).toHaveBeenCalledWith(`hola ${link} 😀`);
  });

  it('rejects text that is only links or emojis', async () => {
    const service = { synthesize: vi.fn() };
    const ctx = context(['https://example.com', '😀']);

    await new TTSCommand(service).execute(ctx);

    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('No hay nada'));
    expect(service.synthesize).not.toHaveBeenCalled();
  });

  it('sends the synthesized audio as an ogg/opus voice note', async () => {
    const audio = Buffer.from('OggS-voice');
    const service = { synthesize: vi.fn().mockResolvedValue(audio) };
    const ctx = context(['hola', 'orbit']);

    await new TTSCommand(service).execute(ctx);

    expect(service.synthesize).toHaveBeenCalledWith('hola orbit');
    expect(ctx.sock.sendMessage).toHaveBeenCalledWith('chat@s.whatsapp.net', {
      audio,
      mimetype: 'audio/ogg; codecs=opus',
      ptt: true,
    });
    expect(ctx.react).toHaveBeenCalledWith('🔊');
    expect(ctx.react).toHaveBeenCalledWith('✅');
  });

  it('reports a synthesis failure instead of staying silent', async () => {
    const service = { synthesize: vi.fn().mockRejectedValue(new Error('edge down')) };
    const ctx = context(['hola']);

    await new TTSCommand(service).execute(ctx);

    expect(ctx.react).toHaveBeenCalledWith('❌');
    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining('❌'));
  });

  it('defaults to the shared service', async () => {
    const spy = vi.spyOn(ttsService, 'synthesize').mockResolvedValue(Buffer.from('ok'));
    const ctx = context(['hola']);

    await new TTSCommand().execute(ctx);

    expect(spy).toHaveBeenCalledWith('hola');
  });
});

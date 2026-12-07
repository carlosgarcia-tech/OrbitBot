/**
 * TTSService.test.ts
 *
 * The orchestrator picks the voice, applies the matching respelling and
 * transcodes once. The engine and the transcoder are injected, so the tests
 * stay offline and fast.
 *
 * @author **Carlos G**
 */

import { describe, expect, it, vi } from 'vitest';
import { env } from '@/config/env.js';
import {
  DEFAULT_ENGLISH_VOICE,
  SPANISH_VOICE,
  TTSService,
} from '../../../src/services/external/TTSService.js';
import type { TtsMp3Engine } from '../../../src/services/external/tts/ttsEngine.js';

const ES_VOICE = SPANISH_VOICE;
const EN_VOICE = env.TTS_EN_VOICE ?? DEFAULT_ENGLISH_VOICE;

/** Engine that records the voice and text and returns a deterministic MP3. */
function fakeEngine(
  implementation: (voice: string, text: string) => Promise<Buffer> = async (voice, text) =>
    Buffer.from(`${voice}:${text}`),
): { engine: TtsMp3Engine; synthesize: ReturnType<typeof vi.fn> } {
  const synthesize = vi.fn(implementation);
  return { engine: { synthesize }, synthesize };
}

/** Transcoder stand-in that prefixes the MP3 bytes. */
function fakeTranscoder(): {
  transcode: (mp3: Buffer) => Promise<Buffer>;
  calls: Buffer[];
} {
  const calls: Buffer[] = [];
  return {
    calls,
    transcode: async mp3 => {
      calls.push(mp3);
      return Buffer.from(`ogg:${mp3.toString()}`);
    },
  };
}

describe('TTSService.synthesize', () => {
  it('uses Dalia and the Spanglish respelling for Spanish text', async () => {
    const { engine, synthesize } = fakeEngine();
    const { transcode, calls } = fakeTranscoder();
    const service = new TTSService({ engine, transcode });

    const audio = await service.synthesize('Hola, eso estuvo shi');

    expect(synthesize).toHaveBeenCalledWith(ES_VOICE, 'Hola, eso estuvo chi');
    expect(calls).toEqual([Buffer.from(`${ES_VOICE}:Hola, eso estuvo chi`)]);
    expect(audio).toEqual(Buffer.from(`ogg:${ES_VOICE}:Hola, eso estuvo chi`));
  });

  it('uses the English voice when most words are English', async () => {
    const { engine, synthesize } = fakeEngine();
    const service = new TTSService({ engine, transcode: async mp3 => mp3 });

    await service.synthesize('Hello, how are you today?');

    expect(synthesize).toHaveBeenCalledWith(EN_VOICE, 'Hello, how are you today?');
  });

  it('falls back to Dalia when the English voice fails', async () => {
    const synthesize = vi
      .fn<TtsMp3Engine['synthesize']>()
      .mockRejectedValueOnce(new Error('English voice down'))
      .mockResolvedValueOnce(Buffer.from('spanish-mp3'));
    const service = new TTSService({
      engine: { synthesize },
      transcode: async mp3 => mp3,
    });

    const audio = await service.synthesize('Hello, how are you today?');

    expect(audio).toEqual(Buffer.from('spanish-mp3'));
    expect(synthesize).toHaveBeenNthCalledWith(1, EN_VOICE, 'Hello, how are you today?');
    expect(synthesize).toHaveBeenNthCalledWith(
      2,
      ES_VOICE,
      'jelou, how are yu today?',
    );
  });

  it('rejects text with nothing readable before touching the engine', async () => {
    const { engine, synthesize } = fakeEngine();
    const service = new TTSService({ engine, transcode: async mp3 => mp3 });

    await expect(service.synthesize('https://example.com 😀')).rejects.toThrow(
      'Texto vacío tras normalizar',
    );
    expect(synthesize).not.toHaveBeenCalled();
  });

  it('does not transcode when synthesis fails', async () => {
    const synthesize = vi.fn().mockRejectedValue(new Error('edge down'));
    const transcode = vi.fn();
    const service = new TTSService({ engine: { synthesize }, transcode });

    await expect(service.synthesize('hola')).rejects.toThrow('edge down');
    expect(transcode).not.toHaveBeenCalled();
  });
});

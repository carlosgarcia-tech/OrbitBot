/**
 * edgeTtsEngine.test.ts
 *
 * The TypeScript backend must escape SSML, split long text at sentence
 * boundaries, concatenate every audio chunk, retry a failed request, reject
 * empty/stalled streams and always close the Edge client. The client factory
 * is injected, so these tests never open a socket.
 *
 * @author **Carlos G**
 */

import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import { Readable } from 'stream';
import {
  EdgeTtsEngine,
  type EdgeTtsClientLike,
} from '../../../../src/services/external/tts/edgeTtsEngine.js';

type FakeClient = EdgeTtsClientLike & {
  toStream: Mock<(chunk: string) => { audioStream: Readable }>;
  close: Mock<() => void>;
};

/** Client whose `toStream` returns the given streams in order. */
function fakeClient(streams: Readable[]): FakeClient {
  let index = 0;
  return {
    setMetadata: vi.fn(async () => undefined),
    toStream: vi.fn<(chunk: string) => { audioStream: Readable }>(() => ({
      audioStream: streams[index++] ?? Readable.from([]),
    })),
    close: vi.fn<() => void>(),
  };
}

/** Stream that never emits data or end, to exercise the timeout. */
function stalledStream(): Readable {
  return new Readable({ read() {} });
}

describe('EdgeTtsEngine', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('escapes the text and concatenates every audio chunk', async () => {
    const client = fakeClient([Readable.from([Buffer.from('aa'), Buffer.from('bb')])]);
    const createClient = vi.fn(async () => client);
    const engine = new EdgeTtsEngine({ createClient });

    const audio = await engine.synthesize('es-MX-DaliaNeural', 'hola & adiós');

    expect(audio).toEqual(Buffer.from('aabb'));
    expect(createClient).toHaveBeenCalledWith('es-MX-DaliaNeural');
    expect(client.toStream).toHaveBeenCalledWith('hola &amp; adiós');
    expect(client.close).toHaveBeenCalledOnce();
  });

  it('splits long text and concatenates one MP3 per chunk', async () => {
    const sentence = 'Orbit convierte texto en voz. ';
    const text = sentence.repeat(10).trim();
    let index = 0;
    const toStream = vi.fn<(chunk: string) => { audioStream: Readable }>(() => ({
      audioStream: Readable.from([Buffer.from(`part${index++}`)]),
    }));
    const client: EdgeTtsClientLike = {
      setMetadata: vi.fn(async () => undefined),
      toStream,
      close: vi.fn(),
    };
    const createClient = vi.fn(async () => client);
    const engine = new EdgeTtsEngine({ createClient, chunkSize: 60 });

    const audio = await engine.synthesize('v', text);

    expect(createClient.mock.calls.length).toBeGreaterThan(1);
    for (const [chunk] of toStream.mock.calls) {
      expect(chunk.length).toBeLessThanOrEqual(60);
      expect(chunk.endsWith('.')).toBe(true);
    }
    expect(audio.toString()).toBe(
      Array.from({ length: index }, (_, part) => `part${part}`).join(''),
    );
  });

  it('retries a failed chunk before giving up', async () => {
    const failing = new Readable({
      read() {
        this.destroy(new Error('connection reset'));
      },
    });
    const client = fakeClient([failing, Readable.from([Buffer.from('ok')])]);
    const createClient = vi.fn(async () => client);
    const engine = new EdgeTtsEngine({ createClient, retries: 1, retryDelayMs: 0 });

    const audio = await engine.synthesize('v', 'hola');

    expect(audio).toEqual(Buffer.from('ok'));
    expect(createClient).toHaveBeenCalledTimes(2);
    expect(client.close).toHaveBeenCalledTimes(2);
  });

  it('rejects after every retry fails', async () => {
    const failing = () =>
      new Readable({
        read() {
          this.destroy(new Error('connection reset'));
        },
      });
    const client = fakeClient([failing(), failing()]);
    const engine = new EdgeTtsEngine({
      createClient: async () => client,
      retries: 1,
      retryDelayMs: 0,
    });

    await expect(engine.synthesize('v', 'hola')).rejects.toThrow('connection reset');
    expect(client.close).toHaveBeenCalledTimes(2);
  });

  it('rejects an empty stream and still closes the client', async () => {
    const client = fakeClient([Readable.from([])]);
    const engine = new EdgeTtsEngine({ createClient: async () => client, retries: 0 });

    await expect(engine.synthesize('v', 'hola')).rejects.toThrow('Empty');
    expect(client.close).toHaveBeenCalledOnce();
  });

  it('propagates a stream error and closes the client', async () => {
    const stream = new Readable({
      read() {
        this.destroy(new Error('connection reset'));
      },
    });
    const client = fakeClient([stream]);
    const engine = new EdgeTtsEngine({ createClient: async () => client, retries: 0 });

    await expect(engine.synthesize('v', 'hola')).rejects.toThrow('connection reset');
    expect(client.close).toHaveBeenCalledOnce();
  });

  it('times out a stalled stream and destroys it', async () => {
    vi.useFakeTimers();
    const stream = stalledStream();
    const client = fakeClient([stream]);
    const engine = new EdgeTtsEngine({
      createClient: async () => client,
      timeoutMs: 1000,
      retries: 0,
    });

    const assertion = expect(engine.synthesize('v', 'hola')).rejects.toThrow('timeout');
    await vi.advanceTimersByTimeAsync(1000);

    await assertion;
    expect(stream.destroyed).toBe(true);
    expect(client.close).toHaveBeenCalledOnce();
  });

  it('does not discard valid audio when close fails', async () => {
    const client = fakeClient([Readable.from([Buffer.from('ok')])]);
    client.close.mockImplementation(() => {
      throw new Error('already closed');
    });
    const engine = new EdgeTtsEngine({ createClient: async () => client, retries: 0 });

    await expect(engine.synthesize('v', 'hola')).resolves.toEqual(Buffer.from('ok'));
  });

  it('retries a client connection failure', async () => {
    const createClient = vi
      .fn<() => Promise<EdgeTtsClientLike>>()
      .mockRejectedValueOnce(new Error('connect failed'))
      .mockResolvedValueOnce(fakeClient([Readable.from([Buffer.from('ok')])]));
    const engine = new EdgeTtsEngine({ createClient, retries: 1, retryDelayMs: 0 });

    await expect(engine.synthesize('v', 'hola')).resolves.toEqual(Buffer.from('ok'));
    expect(createClient).toHaveBeenCalledTimes(2);
  });

  it('rejects empty text without opening a client', async () => {
    const createClient = vi.fn();
    const engine = new EdgeTtsEngine({ createClient });

    await expect(engine.synthesize('v', '   ')).rejects.toThrow('Empty');
    expect(createClient).not.toHaveBeenCalled();
  });
});

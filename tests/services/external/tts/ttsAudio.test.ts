/**
 * ttsAudio.test.ts
 *
 * Pins the ffmpeg contract: pipe MP3 in, get OGG/Opus out, and surface a
 * failed or empty transcode instead of sending a broken voice note.
 *
 * @author **Carlos G**
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn } from 'child_process';
import { mp3ToOggOpus } from '../../../../src/services/external/tts/ttsAudio.js';

vi.mock('child_process', () => ({ spawn: vi.fn() }));

const mockedSpawn = spawn as unknown as ReturnType<typeof vi.fn>;

/** Child process stand-in with controllable stdout and exit code. */
function fakeFfmpeg(options: { output?: Buffer; code?: number; error?: Error } = {}) {
  const output = options.output ?? Buffer.from('OggS-converted');
  const code = options.code ?? 0;

  return {
    stdout: {
      on: (event: string, cb: (chunk: Buffer) => void) => {
        if (event === 'data') setTimeout(() => cb(output), 0);
      },
    },
    stderr: { on: vi.fn() },
    stdin: { end: vi.fn(), on: vi.fn() },
    on: (event: string, cb: (value: number | Error) => void) => {
      const failure = options.error;
      if (event === 'error' && failure) setTimeout(() => cb(failure), 0);
      if (event === 'close') setTimeout(() => cb(code), 0);
    },
  };
}

describe('mp3ToOggOpus', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('pipes the mp3 through ffmpeg as opus/ogg', async () => {
    mockedSpawn.mockImplementation((() => fakeFfmpeg()) as never);

    const result = await mp3ToOggOpus(Buffer.from('mp3'));

    expect(result).toEqual(Buffer.from('OggS-converted'));
    const args = mockedSpawn.mock.calls[0]?.[1] as string[];
    expect(args).toContain('libopus');
    expect(args).toContain('ogg');
    // Pipe input needs an explicit format or ffmpeg hangs probing.
    expect(args.slice(args.indexOf('-f'), args.indexOf('-f') + 2)).toEqual(['-f', 'mp3']);
  });

  it('writes the mp3 to ffmpeg stdin', async () => {
    const child = fakeFfmpeg();
    mockedSpawn.mockImplementation((() => child) as never);

    await mp3ToOggOpus(Buffer.from('payload'));

    expect(child.stdin.end).toHaveBeenCalledWith(Buffer.from('payload'));
  });

  it('rejects when ffmpeg exits with an error', async () => {
    mockedSpawn.mockImplementation((() => fakeFfmpeg({ code: 1 })) as never);

    await expect(mp3ToOggOpus(Buffer.from('mp3'))).rejects.toThrow('ffmpeg');
  });

  it('rejects when ffmpeg produces no output', async () => {
    mockedSpawn.mockImplementation((() => fakeFfmpeg({ output: Buffer.alloc(0) })) as never);

    await expect(mp3ToOggOpus(Buffer.from('mp3'))).rejects.toThrow('ffmpeg');
  });

  it('propagates spawn errors', async () => {
    mockedSpawn.mockImplementation((() => fakeFfmpeg({ error: new Error('ENOENT') })) as never);

    await expect(mp3ToOggOpus(Buffer.from('mp3'))).rejects.toThrow('ENOENT');
  });
});

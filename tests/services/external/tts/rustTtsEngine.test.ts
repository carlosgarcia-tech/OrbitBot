/**
 * rustTtsEngine.test.ts
 *
 * The Rust backend is a one-shot process: the tests fake the child so the
 * protocol, the stdin write, the timeout and the error paths stay offline.
 *
 * @author **Carlos G**
 */

import { EventEmitter } from 'events';
import { PassThrough } from 'stream';
import { describe, expect, it, vi } from 'vitest';
import {
  RUST_TTS_FORMAT,
  RustTtsEngine,
  TtsSidecarError,
  type TtsSidecarSpawn,
} from '../../../../src/services/external/tts/rustTtsEngine.js';
import type { ChildProcess } from 'child_process';

interface FakeChild extends EventEmitter {
  stdout: PassThrough;
  stderr: PassThrough;
  stdin: PassThrough;
  kill: ReturnType<typeof vi.fn>;
}

/** Child process stand-in with real streams for stdout/stderr/stdin. */
function fakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.kill = vi.fn();
  return child;
}

describe('RustTtsEngine', () => {
  it('writes the text to stdin and returns the mp3 from stdout', async () => {
    let written = '';
    const spawn = vi.fn<TtsSidecarSpawn>(() => {
      const child = fakeChild();
      child.stdin.on('data', chunk => {
        written += chunk.toString();
      });
      setTimeout(() => {
        child.stdout.end(Buffer.from('mp3-bytes'));
        child.emit('close', 0);
      }, 0);
      return child as unknown as ChildProcess;
    });
    const engine = new RustTtsEngine({ binaryPath: '/bin/orbit-tts', spawn });

    const audio = await engine.synthesize('es-MX-DaliaNeural', 'hola');

    expect(audio).toEqual(Buffer.from('mp3-bytes'));
    expect(written).toBe('hola');
    expect(spawn).toHaveBeenCalledWith(
      '/bin/orbit-tts',
      ['--voice', 'es-MX-DaliaNeural', '--format', RUST_TTS_FORMAT],
      expect.objectContaining({ stdio: ['pipe', 'pipe', 'pipe'] }),
    );
  });

  it('rejects with the sidecar stderr when it exits with an error', async () => {
    const spawn = vi.fn<TtsSidecarSpawn>(() => {
      const child = fakeChild();
      setTimeout(() => {
        child.stderr.end('voice not found');
        child.emit('close', 1);
      }, 0);
      return child as unknown as ChildProcess;
    });
    const engine = new RustTtsEngine({ binaryPath: '/bin/orbit-tts', spawn });

    await expect(engine.synthesize('v', 'hola')).rejects.toThrow('voice not found');
  });

  it('rejects when the sidecar exits without audio', async () => {
    const spawn = vi.fn<TtsSidecarSpawn>(() => {
      const child = fakeChild();
      setTimeout(() => child.emit('close', 0), 0);
      return child as unknown as ChildProcess;
    });
    const engine = new RustTtsEngine({ binaryPath: '/bin/orbit-tts', spawn });

    await expect(engine.synthesize('v', 'hola')).rejects.toThrow('no audio');
  });

  it('kills the sidecar when it exceeds the timeout', async () => {
    const child = fakeChild();
    const engine = new RustTtsEngine({
      binaryPath: '/bin/orbit-tts',
      spawn: () => child as unknown as ChildProcess,
      timeoutMs: 10,
    });

    await expect(engine.synthesize('v', 'hola')).rejects.toThrow('did not answer');
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
  });

  it('rejects when the binary cannot be spawned', async () => {
    const engine = new RustTtsEngine({
      binaryPath: '/missing/orbit-tts',
      spawn: () => {
        throw new Error('ENOENT');
      },
    });

    await expect(engine.synthesize('v', 'hola')).rejects.toBeInstanceOf(TtsSidecarError);
  });

  it('reports a stable error code', async () => {
    const engine = new RustTtsEngine({
      binaryPath: '/missing/orbit-tts',
      spawn: () => {
        throw new Error('ENOENT');
      },
    });

    await expect(engine.synthesize('v', 'hola')).rejects.toMatchObject({ code: 'E_SPAWN' });
  });
});

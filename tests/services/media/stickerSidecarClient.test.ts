/**
 * stickerSidecarClient.test.ts
 *
 * Exercises the Node half of the stdio protocol with an in-process fake
 * child: handshake, framing, per-request errors, timeouts, crashes and the
 * restart budget that disables Rust for a while.
 *
 * @author **Carlos G**
 */

import { EventEmitter } from 'events';
import { PassThrough, Writable } from 'stream';
import type { ChildProcess } from 'child_process';
import { describe, expect, it, vi } from 'vitest';
import {
  StickerSidecarClient,
  StickerSidecarError,
  type StickerSidecarSpawn,
} from '../../../src/services/media/stickerSidecarClient.js';

interface WireHeader {
  id: number;
  op: string;
  payloadLength?: number;
  [key: string]: unknown;
}

type Handler = (
  header: WireHeader,
  payload: Buffer,
  reply: (header: Record<string, unknown>, payload?: Buffer) => void,
) => void;

/** Minimal stand-in for a spawned sidecar that speaks the real framing. */
class FakeChild extends EventEmitter {
  killed = false;
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly stdin: Writable;
  private buffer: Buffer = Buffer.alloc(0);

  constructor(private readonly handler: Handler) {
    super();
    this.stdin = new Writable({
      write: (chunk: Buffer, _encoding, callback) => {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        this.pump();
        callback();
      },
    });
  }

  private pump(): void {
    while (this.buffer.length >= 4) {
      const headerLength = this.buffer.readUInt32BE(0);
      if (this.buffer.length < 4 + headerLength) return;
      let header: WireHeader;
      try {
        header = JSON.parse(this.buffer.subarray(4, 4 + headerLength).toString('utf8'));
      } catch {
        return;
      }
      const payloadLength = header.payloadLength ?? 0;
      if (this.buffer.length < 4 + headerLength + payloadLength) return;

      const payload = Buffer.from(
        this.buffer.subarray(4 + headerLength, 4 + headerLength + payloadLength),
      );
      this.buffer = this.buffer.subarray(4 + headerLength + payloadLength);
      this.handler(header, payload, (replyHeader, replyPayload = Buffer.alloc(0)) =>
        this.send(replyHeader, replyPayload),
      );
    }
  }

  /** Writes one framed response into stdout. */
  send(header: Record<string, unknown>, payload: Buffer): void {
    const json = Buffer.from(JSON.stringify(header), 'utf8');
    const length = Buffer.alloc(4);
    length.writeUInt32BE(json.length, 0);
    this.stdout.write(Buffer.concat([length, json, payload]));
  }

  kill(): boolean {
    this.killed = true;
    return true;
  }

  end(): void {
    this.killed = true;
  }
}

function fakeSpawn(handler: Handler): {
  spawn: StickerSidecarSpawn;
  child: () => FakeChild;
  children: () => FakeChild[];
} {
  const spawned: FakeChild[] = [];
  return {
    spawn: (_command, _args, _options) => {
      const created = new FakeChild(handler);
      spawned.push(created);
      return created as unknown as ChildProcess;
    },
    child: () => {
      const created = spawned.at(-1);
      if (!created) throw new Error('spawn was not called');
      return created;
    },
    children: () => spawned,
  };
}

function helloReply(header: WireHeader): Record<string, unknown> {
  return {
    id: header.id,
    ok: true,
    protocol: 1,
    payloadLength: 0,
    code: 'OK',
    server: 'orbit-sticker/0.1.0',
    capabilities: ['webp-anim', 'png-frames'],
  };
}

describe('StickerSidecarClient', () => {
  it('performs the handshake and reports the advertised build', async () => {
    const { spawn } = fakeSpawn((header, _payload, reply) => reply(helloReply(header)));
    const client = new StickerSidecarClient({ spawn, binaryPath: '/fake/orbit-sticker' });

    const info = await client.probe();

    expect(info.server).toBe('orbit-sticker/0.1.0');
    expect(info.version).toBe('0.1.0');
    expect(info.capabilities).toContain('webp-anim');
    expect(client.isAvailable()).toBe(true);
    expect(client.status()).toMatchObject({ available: true, path: '/fake/orbit-sticker' });
    client.close();
  });

  it('serialises encodes and returns the WebP payload', async () => {
    const { spawn } = fakeSpawn((header, _payload, reply) => {
      if (header.op === 'hello') {
        reply(helloReply(header));
        return;
      }
      reply(
        {
          id: header.id,
          ok: true,
          protocol: 1,
          code: 'OK',
          payloadLength: 4,
          meta: { width: 2, height: 2, frames: 2, bytes: 4 },
        },
        Buffer.from('RIFF'),
      );
    });
    const client = new StickerSidecarClient({ spawn, binaryPath: '/fake/orbit-sticker' });
    await client.probe();

    const [first, second] = await Promise.all([
      client.encode({
        frames: [{ data: Buffer.from('a'), delayMs: 100 }],
        quality: 75,
        width: 2,
        height: 2,
      }),
      client.encode({
        frames: [{ data: Buffer.from('b'), delayMs: 150 }],
        quality: 75,
        width: 2,
        height: 2,
      }),
    ]);

    expect(first.toString()).toBe('RIFF');
    expect(second.toString()).toBe('RIFF');
    client.close();
  });

  it('marks encoder errors as recoverable and protocol errors as fatal', async () => {
    let op = 'hello';
    const { spawn } = fakeSpawn((header, _payload, reply) => {
      if (op === 'hello') {
        reply(helloReply(header));
        return;
      }
      reply({
        id: header.id,
        ok: false,
        protocol: 1,
        code: 'E_ENCODE',
        payloadLength: 0,
        message: 'boom',
      });
    });
    const client = new StickerSidecarClient({ spawn, binaryPath: '/fake/orbit-sticker' });
    await client.probe();
    op = 'encode';

    const error = await client
      .encode({ frames: [{ data: Buffer.from('a'), delayMs: 100 }], quality: 75, width: 2, height: 2 })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(StickerSidecarError);
    expect((error as StickerSidecarError).code).toBe('E_ENCODE');
    expect((error as StickerSidecarError).fatal).toBe(false);
    client.close();
  });

  it('times out a silent request and disables the child', async () => {
    const { spawn } = fakeSpawn((header, _payload, reply) => {
      if (header.op === 'hello') reply(helloReply(header));
    });
    const client = new StickerSidecarClient({
      spawn,
      binaryPath: '/fake/orbit-sticker',
      requestTimeoutMs: 20,
    });
    await client.probe();

    const error = await client
      .encode({ frames: [{ data: Buffer.from('a'), delayMs: 100 }], quality: 75, width: 2, height: 2 })
      .catch((caught: unknown) => caught);

    expect((error as StickerSidecarError).code).toBe('E_TIMEOUT');
    expect(client.isAvailable()).toBe(false);
    client.close();
  });

  it('rejects pending requests when the process exits', async () => {
    const { spawn, child } = fakeSpawn((header, _payload, reply) => {
      if (header.op === 'hello') reply(helloReply(header));
    });
    const client = new StickerSidecarClient({ spawn, binaryPath: '/fake/orbit-sticker' });
    await client.probe();

    const pending = client.encode({
      frames: [{ data: Buffer.from('a'), delayMs: 100 }],
      quality: 75,
      width: 2,
      height: 2,
    });
    // Let the queued request reach the fake's stdin before killing it.
    await new Promise(resolve => setTimeout(resolve, 0));
    child().emit('exit', 1, null);

    const error = await pending.catch((caught: unknown) => caught);

    expect((error as StickerSidecarError).code).toBe('E_CRASH');
    expect((error as StickerSidecarError).fatal).toBe(true);
    expect(client.isAvailable()).toBe(false);
    client.close();
  });

  it('rejects a malformed response header as a protocol error', async () => {
    const { spawn, child } = fakeSpawn((header, _payload, reply) => {
      if (header.op === 'hello') reply(helloReply(header));
    });
    const client = new StickerSidecarClient({ spawn, binaryPath: '/fake/orbit-sticker' });
    await client.probe();

    const pending = client.encode({
      frames: [{ data: Buffer.from('a'), delayMs: 100 }],
      quality: 75,
      width: 2,
      height: 2,
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(0, 0);
    child().stdout.write(length);

    const error = await pending.catch((caught: unknown) => caught);

    expect((error as StickerSidecarError).code).toBe('E_PROTOCOL');
    expect((error as StickerSidecarError).fatal).toBe(true);
    client.close();
  });

  it('ignores the exit of a child that was already replaced', async () => {
    const { spawn, child } = fakeSpawn((header, _payload, reply) => {
      if (header.op === 'hello') reply(helloReply(header));
    });
    const client = new StickerSidecarClient({ spawn, binaryPath: '/fake/orbit-sticker' });
    await client.probe();
    const first = child();
    client.close();
    await client.probe();

    first.emit('exit', 1, null);

    expect(client.isAvailable()).toBe(true);
    client.close();
  });

  it('turns a stdin error into a fatal crash instead of killing the process', async () => {
    const { spawn, child } = fakeSpawn((header, _payload, reply) => {
      if (header.op === 'hello') reply(helloReply(header));
    });
    const client = new StickerSidecarClient({ spawn, binaryPath: '/fake/orbit-sticker' });
    await client.probe();
    const pending = client.encode({
      frames: [{ data: Buffer.from('a'), delayMs: 100 }],
      quality: 75,
      width: 2,
      height: 2,
    });
    await new Promise(resolve => setTimeout(resolve, 0));
    child().stdin.emit('error', new Error('write EPIPE'));

    const error = await pending.catch((caught: unknown) => caught);

    expect((error as StickerSidecarError).code).toBe('E_CRASH');
    expect((error as StickerSidecarError).fatal).toBe(true);
    expect(client.isAvailable()).toBe(false);
    client.close();
  });

  it('rejects a non-integer payload length as a protocol error', async () => {
    let op = 'hello';
    const { spawn } = fakeSpawn((header, _payload, reply) => {
      if (op === 'hello') {
        reply(helloReply(header));
        return;
      }
      reply(
        { id: header.id, ok: true, protocol: 1, code: 'OK', payloadLength: 1.5 },
        Buffer.alloc(4),
      );
    });
    const client = new StickerSidecarClient({ spawn, binaryPath: '/fake/orbit-sticker' });
    await client.probe();
    op = 'encode';

    const error = await client
      .encode({ frames: [{ data: Buffer.from('a'), delayMs: 100 }], quality: 75, width: 2, height: 2 })
      .catch((caught: unknown) => caught);

    expect((error as StickerSidecarError).code).toBe('E_PROTOCOL');
    expect((error as StickerSidecarError).fatal).toBe(true);
    client.close();
  });

  it('rejects an oversized request before spawning the sidecar', async () => {
    const spawn = vi.fn();
    const client = new StickerSidecarClient({
      spawn: spawn as unknown as StickerSidecarSpawn,
      binaryPath: '/fake/orbit-sticker',
    });

    const error = await client
      .encode({
        frames: Array.from({ length: 1_001 }, () => ({ data: Buffer.from('a'), delayMs: 10 })),
        quality: 75,
        width: 2,
        height: 2,
      })
      .catch((caught: unknown) => caught);

    expect((error as StickerSidecarError).code).toBe('E_LIMIT_FRAMES');
    expect((error as StickerSidecarError).fatal).toBe(false);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('enters cooldown after the restart budget is spent', async () => {
    const now = vi.fn(() => 1_000);
    const { spawn } = fakeSpawn((header, _payload, reply) => {
      if (header.op === 'hello') reply(helloReply(header));
    });
    const client = new StickerSidecarClient({
      spawn,
      binaryPath: '/fake/orbit-sticker',
      handshakeTimeoutMs: 10,
      requestTimeoutMs: 10,
      maxRestartsPerHour: 1,
      cooldownMs: 60_000,
      now,
    });

    const first = await client
      .encode({ frames: [{ data: Buffer.from('a'), delayMs: 100 }], quality: 75, width: 2, height: 2 })
      .catch((caught: unknown) => caught);
    expect((first as StickerSidecarError).code).toBe('E_TIMEOUT');

    const second = await client
      .encode({ frames: [{ data: Buffer.from('a'), delayMs: 100 }], quality: 75, width: 2, height: 2 })
      .catch((caught: unknown) => caught);

    expect((second as StickerSidecarError).code).toBe('E_COOLDOWN');
    expect(client.status().disabledUntil).toBe(61_000);
    client.close();
  });
});

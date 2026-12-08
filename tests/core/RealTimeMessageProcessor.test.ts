/**
 * RealTimeMessageProcessor.test.ts
 *
 * Concurrency controller: strict FIFO for the sequential lane, fixed caps for
 * the parallel and heavy lanes, and dedupe while a message is queued or
 * running.
 */

import { describe, it, expect } from 'vitest';
import { RealTimeMessageProcessor } from '@/core/RealTimeMessageProcessor.js';

/** Promise whose resolution the test controls. */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(res => {
    resolve = res;
  });
  return { promise, resolve };
}

/**
 * Lets pending promise chains and scheduled immediates drain.
 *
 * Freeing a slot runs through `finally` and then a `setImmediate` that starts
 * the next item, so a single turn is not always enough.
 */
const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 3; turn++) {
    await new Promise(resolve => setImmediate(resolve));
  }
};

/** Starts `count` gated tasks and returns the ids in start order. */
function startGated(
  processor: RealTimeMessageProcessor,
  count: number,
  lane: 'sequential' | 'parallel' | 'heavy',
  started: string[],
): Array<ReturnType<typeof deferred>> {
  return Array.from({ length: count }, (_, index) => {
    const gate = deferred();
    const id = `${lane}-${index}`;
    void processor.process(
      id,
      async () => {
        started.push(id);
        await gate.promise;
      },
      lane,
    );
    return gate;
  });
}

describe('RealTimeMessageProcessor', () => {
  it('runs the sequential lane one at a time in FIFO order', async () => {
    const processor = new RealTimeMessageProcessor();
    const started: string[] = [];
    const gates = startGated(processor, 2, 'sequential', started);

    await flush();
    expect(started).toEqual(['sequential-0']);

    gates[0].resolve();
    await flush();
    expect(started).toEqual(['sequential-0', 'sequential-1']);

    gates[1].resolve();
    await flush();
    expect(processor.getStats().sequentialQueued).toBe(0);
  });

  it('runs sequential commands from different chats concurrently', async () => {
    const processor = new RealTimeMessageProcessor();
    const started: string[] = [];
    const gates = ['chat-a', 'chat-b'].map((chat, index) => {
      const gate = deferred();
      void processor.process(
        `chat-message-${index}`,
        async () => {
          started.push(chat);
          await gate.promise;
        },
        'sequential',
        chat,
      );
      return gate;
    });

    await flush();
    expect(started.sort()).toEqual(['chat-a', 'chat-b']);

    gates.forEach(gate => gate.resolve());
    await flush();
    expect(processor.getStats().sequentialQueued).toBe(0);
    expect(processor.getStats().sequentialActive).toBe(0);
  });

  it('caps concurrent sequential chats at four', async () => {
    const processor = new RealTimeMessageProcessor();
    const gates: Array<ReturnType<typeof deferred>> = [];

    for (let index = 0; index < 5; index++) {
      const gate = deferred();
      gates.push(gate);
      void processor.process(
        `capped-${index}`,
        async () => {
          await gate.promise;
        },
        'sequential',
        `chat-${index}`,
      );
    }

    await flush();
    expect(processor.getStats().sequentialActive).toBe(4);

    gates[0].resolve();
    await flush();
    // The freed slot is handed to the fifth chat, so the cap holds at four.
    expect(processor.getStats().sequentialActive).toBe(4);

    gates.slice(1).forEach(gate => gate.resolve());
    await flush();
    expect(processor.getStats().sequentialActive).toBe(0);
    expect(processor.getStats().sequentialQueued).toBe(0);
  });

  it('caps the parallel lane at five tasks', async () => {
    const processor = new RealTimeMessageProcessor();
    const started: string[] = [];
    const gates = startGated(processor, 6, 'parallel', started);

    await flush();
    expect(started).toHaveLength(5);
    expect(processor.getStats().activeParallel).toBe(5);
    expect(processor.getStats().parallelQueued).toBe(1);

    gates[0].resolve();
    await flush();
    expect(started).toHaveLength(6);

    gates.slice(1).forEach(gate => gate.resolve());
    await flush();
    expect(processor.getStats().activeParallel).toBe(0);
  });

  it('caps the heavy lane at two tasks', async () => {
    const processor = new RealTimeMessageProcessor();
    const started: string[] = [];
    const gates = startGated(processor, 3, 'heavy', started);

    await flush();
    expect(started).toEqual(['heavy-0', 'heavy-1']);
    expect(processor.getStats().heavyQueued).toBe(1);

    gates[0].resolve();
    await flush();
    expect(started).toContain('heavy-2');

    gates.slice(1).forEach(gate => gate.resolve());
    await flush();
    expect(processor.getStats().activeHeavy).toBe(0);
  });

  it('rejects a duplicate message id while it is queued or running', async () => {
    const processor = new RealTimeMessageProcessor();
    const gate = deferred();
    const started: string[] = [];

    const first = await processor.process('same-id', async () => {
      started.push('first');
      await gate.promise;
    });
    const duplicate = await processor.process('same-id', async () => {
      started.push('second');
    });

    expect(first).toBe(true);
    expect(duplicate).toBe(false);

    gate.resolve();
    await flush();
    expect(started).toEqual(['first']);

    // After completion the id is free to be submitted again.
    const again = await processor.process('same-id', async () => {
      started.push('third');
    });
    expect(again).toBe(true);
    await flush();
    expect(started).toEqual(['first', 'third']);
  });

  it('reports queued and running work in its stats snapshot', async () => {
    const processor = new RealTimeMessageProcessor();
    const gate = deferred();

    void processor.process(
      'stats-1',
      async () => {
        await gate.promise;
      },
      'parallel',
    );

    await flush();
    expect(processor.getStats()).toMatchObject({
      processing: 1,
      parallelQueued: 0,
      activeParallel: 1,
      pending: 1,
    });

    gate.resolve();
    await flush();
    expect(processor.getStats()).toMatchObject({ processing: 0, pending: 0 });
  });

  it('caps the guard lane at three tasks and drains it in FIFO order', async () => {
    const processor = new RealTimeMessageProcessor();
    const started: string[] = [];
    const gates = Array.from({ length: 5 }, (_, index) => {
      const gate = deferred();
      const id = `guard-${index}`;
      void processor.processGuard(id, async () => {
        started.push(id);
        await gate.promise;
      });
      return gate;
    });

    await flush();
    expect(started).toEqual(['guard-0', 'guard-1', 'guard-2']);
    expect(processor.getStats().activeGuard).toBe(3);
    expect(processor.getStats().guardQueued).toBe(2);

    gates.slice(0, 2).forEach(gate => gate.resolve());
    await flush();
    expect(started).toHaveLength(5);
    expect(processor.getStats().guardQueued).toBe(0);

    gates.slice(2).forEach(gate => gate.resolve());
    await flush();
    expect(processor.getStats().activeGuard).toBe(0);
  });

  it('deduplicates a message id across the command and guard lanes', async () => {
    const processor = new RealTimeMessageProcessor();
    const gate = deferred();
    let guardRan = false;

    const first = await processor.process(
      'shared-id',
      async () => {
        await gate.promise;
      },
      'parallel',
    );
    const duplicate = await processor.processGuard('shared-id', async () => {
      guardRan = true;
    });

    expect(first).toBe(true);
    expect(duplicate).toBe(false);

    gate.resolve();
    await flush();
    expect(guardRan).toBe(false);
  });

  it('reports guard queue, non-command rate and timeouts in its stats snapshot', async () => {
    const processor = new RealTimeMessageProcessor();
    processor.recordGuardTimeout();
    void processor.processGuard('guard-stats', async () => {});

    await flush();

    expect(processor.getStats()).toMatchObject({
      guardQueued: 0,
      activeGuard: 0,
      nonCommandsPerMinute: 1,
      guardTimeouts: 1,
    });
  });

  it('releases the guard slot when a guard fails', async () => {
    const processor = new RealTimeMessageProcessor();
    const errors: string[] = [];
    processor.on('error', (id: string) => errors.push(id));

    const accepted = await processor.processGuard('bad-guard', async () => {
      throw new Error('boom');
    });
    await flush();

    expect(accepted).toBe(true);
    expect(errors).toEqual(['bad-guard']);
    expect(processor.getStats().activeGuard).toBe(0);
    expect(processor.getStats().pending).toBe(0);
  });
});

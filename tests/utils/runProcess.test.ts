/**
 * runProcess.test.ts
 *
 * The audio-sticker encoder depends on two guarantees from this helper: a
 * hung process is killed instead of holding a shared slot, and a missing
 * binary surfaces as a spawn error so it can be reported clearly.
 */

import { describe, it, expect } from 'vitest';
import { runProcess } from '@/utils/runProcess.js';
import { processSlots } from '@/utils/processSlots.js';

describe('runProcess', () => {
  it('returns stdout from a successful process', async () => {
    const output = await runProcess(process.execPath, ['-e', 'process.stdout.write("hola")'], {
      timeoutMs: 10_000,
    });

    expect(output).toBe('hola');
  });

  it('rejects with the stderr tail on a non-zero exit', async () => {
    await expect(
      runProcess(process.execPath, ['-e', 'console.error("boom"); process.exit(2)'], {
        timeoutMs: 10_000,
      }),
    ).rejects.toThrow('boom');
  });

  it('kills the process and rejects when the timeout expires', async () => {
    const started = Date.now();

    await expect(
      runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { timeoutMs: 100 }),
    ).rejects.toThrow('PROCESS_TIMEOUT');
    expect(Date.now() - started).toBeLessThan(3000);
  });

  it('propagates ENOENT for a missing binary', async () => {
    await expect(runProcess('definitely-not-a-binary-xyz', [])).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('frees its shared slot after a timed-out process', async () => {
    await processSlots
      .run(() =>
        runProcess(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], { timeoutMs: 100 }),
      )
      .catch(() => undefined);

    expect(processSlots.running).toBe(0);
  });
});

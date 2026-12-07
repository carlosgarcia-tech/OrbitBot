/**
 * fallbackTtsEngine.test.ts
 *
 * The fallback keeps `!tts` working when Rust is missing or broken, and the
 * cooldown stops a dead sidecar from being spawned on every request.
 *
 * @author **Carlos G**
 */

import { describe, expect, it, vi } from 'vitest';
import { FallbackTtsEngine } from '../../../../src/services/external/tts/fallbackTtsEngine.js';
import type { TtsMp3Engine } from '../../../../src/services/external/tts/ttsEngine.js';

function engine(result: Buffer | Error): {
  engine: TtsMp3Engine;
  synthesize: ReturnType<typeof vi.fn>;
} {
  const synthesize = vi.fn(async () => {
    if (result instanceof Error) throw result;
    return result;
  });
  return { engine: { synthesize }, synthesize };
}

describe('FallbackTtsEngine', () => {
  it('returns the primary audio without touching the fallback', async () => {
    const primary = engine(Buffer.from('rust'));
    const fallback = engine(Buffer.from('ts'));
    const service = new FallbackTtsEngine(primary.engine, fallback.engine);

    await expect(service.synthesize('v', 'hola')).resolves.toEqual(Buffer.from('rust'));
    expect(fallback.synthesize).not.toHaveBeenCalled();
  });

  it('falls back when the primary fails and reports it once', async () => {
    const primary = engine(new Error('rust down'));
    const fallback = engine(Buffer.from('ts'));
    const onFallback = vi.fn();
    const service = new FallbackTtsEngine(primary.engine, fallback.engine, { onFallback });

    await expect(service.synthesize('v', 'hola')).resolves.toEqual(Buffer.from('ts'));
    expect(onFallback).toHaveBeenCalledOnce();
    expect(fallback.synthesize).toHaveBeenCalledWith('v', 'hola');
  });

  it('skips the primary during the cooldown', async () => {
    let now = 1000;
    const primary = engine(new Error('rust down'));
    const fallback = engine(Buffer.from('ts'));
    const service = new FallbackTtsEngine(primary.engine, fallback.engine, {
      cooldownMs: 5000,
      now: () => now,
      onFallback: () => undefined,
    });

    await service.synthesize('v', 'uno');
    now += 1000;
    await service.synthesize('v', 'dos');

    expect(primary.synthesize).toHaveBeenCalledOnce();
    expect(fallback.synthesize).toHaveBeenCalledTimes(2);
  });

  it('retries the primary after the cooldown', async () => {
    let now = 1000;
    const primary = engine(new Error('rust down'));
    const fallback = engine(Buffer.from('ts'));
    const service = new FallbackTtsEngine(primary.engine, fallback.engine, {
      cooldownMs: 5000,
      now: () => now,
      onFallback: () => undefined,
    });

    await service.synthesize('v', 'uno');
    now += 5000;
    await service.synthesize('v', 'dos');

    expect(primary.synthesize).toHaveBeenCalledTimes(2);
  });

  it('propagates a fallback failure', async () => {
    const primary = engine(new Error('rust down'));
    const fallback = engine(new Error('ts down'));
    const service = new FallbackTtsEngine(primary.engine, fallback.engine, {
      onFallback: () => undefined,
    });

    await expect(service.synthesize('v', 'hola')).rejects.toThrow('ts down');
  });
});

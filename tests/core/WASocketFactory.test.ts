/**
 * WASocketFactory.test.ts
 *
 * The WA version comes from `fetchLatestWaWebVersion` only when Baileys
 * reports it as the latest; otherwise the last version that worked is reused.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const { fetchLatest } = vi.hoisted(() => ({ fetchLatest: vi.fn() }));

vi.mock('baileys', async importOriginal => {
  const actual = await importOriginal<typeof import('baileys')>();
  return { ...actual, fetchLatestWaWebVersion: fetchLatest };
});

/** Fresh module state per test: the version cache lives at module scope. */
async function loadFactory(): Promise<typeof import('@/core/WASocketFactory.js')> {
  vi.resetModules();
  return await import('@/core/WASocketFactory.js');
}

describe('getWAVersion', () => {
  beforeEach(() => {
    fetchLatest.mockReset();
  });

  it('uses the fetched version when Baileys reports it as the latest', async () => {
    fetchLatest.mockResolvedValue({ version: [2, 3000, 42], isLatest: true });
    const { getWAVersion } = await loadFactory();

    await expect(getWAVersion()).resolves.toEqual([2, 3000, 42]);
  });

  it('falls back to the forced version when the fetched one is stale', async () => {
    fetchLatest.mockResolvedValue({ version: [2, 3000, 1], isLatest: false });
    const { getWAVersion, FORCED_WA_VERSION } = await loadFactory();

    await expect(getWAVersion()).resolves.toEqual(FORCED_WA_VERSION);
  });

  it('falls back to the forced version when the fetch fails', async () => {
    fetchLatest.mockRejectedValue(new Error('offline'));
    const { getWAVersion, FORCED_WA_VERSION } = await loadFactory();

    await expect(getWAVersion()).resolves.toEqual(FORCED_WA_VERSION);
  });

  it('fetches once and reuses the version', async () => {
    fetchLatest.mockResolvedValue({ version: [2, 3000, 42], isLatest: true });
    const { getWAVersion } = await loadFactory();

    await getWAVersion();
    await getWAVersion();

    expect(fetchLatest).toHaveBeenCalledTimes(1);
  });

  it('gives the socket options the resolved version', async () => {
    fetchLatest.mockResolvedValue({ version: [2, 3000, 42], isLatest: true });
    const { buildWASocketOptions } = await loadFactory();

    const options = await buildWASocketOptions({ auth: {} as never });

    expect(options.version).toEqual([2, 3000, 42]);
  });
});

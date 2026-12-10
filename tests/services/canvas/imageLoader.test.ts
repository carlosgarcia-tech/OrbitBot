/**
 * imageLoader.test.ts
 *
 * The canvas cards load avatars through this helper, so it must decode data
 * URLs, survive a dead remote URL, and reuse the decoded image instead of
 * downloading it again on every render.
 *
 * @author **Carlos G**
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createCanvas } from '@napi-rs/canvas';
import { clearImageCache, loadImageCached } from '@/services/canvas/imageLoader.js';

function avatarDataUrl(): string {
  const canvas = createCanvas(16, 16);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#22D3EE';
  ctx.fillRect(0, 0, 16, 16);
  return `data:image/png;base64,${canvas.toBuffer('image/png').toString('base64')}`;
}

afterEach(() => {
  clearImageCache();
  vi.unstubAllGlobals();
});

describe('loadImageCached', () => {
  it('returns null for an empty source', async () => {
    await expect(loadImageCached('')).resolves.toBeNull();
  });

  it('decodes a data URL and reuses the decoded image', async () => {
    const url = avatarDataUrl();

    const first = await loadImageCached(url);
    const second = await loadImageCached(url);

    expect(first).not.toBeNull();
    expect(first?.width).toBe(16);
    expect(second).toBe(first);
  });

  it('returns null for an unreachable URL and caches the failure', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('network down'));
    vi.stubGlobal('fetch', fetchMock);

    await expect(loadImageCached('https://example.test/avatar.jpg')).resolves.toBeNull();
    await expect(loadImageCached('https://example.test/avatar.jpg')).resolves.toBeNull();

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('downloads and decodes a remote image', async () => {
    const bytes = Buffer.from(avatarDataUrl().split(',')[1], 'base64');
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      arrayBuffer: async () => bytes,
    });
    vi.stubGlobal('fetch', fetchMock);

    const image = await loadImageCached('https://example.test/avatar.png');

    expect(image?.width).toBe(16);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('retries after the cache is cleared', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: false });
    vi.stubGlobal('fetch', fetchMock);

    await loadImageCached('https://example.test/missing.jpg');
    clearImageCache();
    await loadImageCached('https://example.test/missing.jpg');

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

/**
 * imageLoader.ts
 *
 * Shared image loading for the canvas cards. Avatars are the slow part of a
 * render: a remote URL means a network round-trip and every `loadImage` call
 * decodes the bytes again. This module bounds the remote download, caches the
 * decoded image for a few minutes and returns `null` on any failure so a card
 * can fall back to the packaged avatar instead of hanging or throwing.
 *
 * @author **Carlos G**
 */

import { loadImage } from '@napi-rs/canvas';

export type LoadedImage = Awaited<ReturnType<typeof loadImage>>;

/** Avatars are reused between renders; downloading them again is the slow part. */
const CACHE_TTL_MS = 10 * 60_000;
/** Keeps the cache bounded when many users are rendered. */
const CACHE_MAX = 64;
/** WhatsApp CDN URLs can be slow or blocked; never let a card hang on one. */
const REMOTE_TIMEOUT_MS = 6_000;

interface CachedImage {
  image: LoadedImage | null;
  expiresAt: number;
}

const cache = new Map<string, CachedImage>();

/** Drops every cached image; used by tests that need a clean slate. */
export function clearImageCache(): void {
  cache.clear();
}

function remember(src: string, image: LoadedImage | null): void {
  const now = Date.now();
  cache.set(src, { image, expiresAt: now + CACHE_TTL_MS });
  if (cache.size <= CACHE_MAX) return;

  for (const [key, entry] of cache) {
    if (entry.expiresAt <= now) cache.delete(key);
  }
  while (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/**
 * Decodes a data URL or downloads an image URL, reusing recent results.
 *
 * @param src `data:` URL, `http(s)` URL or empty string.
 * @returns The decoded image, or `null` when it is empty or unreachable.
 */
export async function loadImageCached(src: string): Promise<LoadedImage | null> {
  try {
    if (!src) return null;

    const cached = cache.get(src);
    if (cached && cached.expiresAt > Date.now()) return cached.image;

    if (src.startsWith('data:')) {
      const buffer = Buffer.from(src.slice(src.indexOf(',') + 1), 'base64');
      const image = await loadImage(buffer);
      remember(src, image);
      return image;
    }

    // Download through fetch so a dead CDN link fails fast instead of
    // blocking the command until the socket times out.
    const response = await fetch(src, { signal: AbortSignal.timeout(REMOTE_TIMEOUT_MS) });
    const image = response.ok ? await loadImage(Buffer.from(await response.arrayBuffer())) : null;
    remember(src, image);
    return image;
  } catch {
    remember(src, null);
    return null;
  }
}

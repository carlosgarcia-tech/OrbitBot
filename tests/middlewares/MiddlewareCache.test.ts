/**
 * MiddlewareCache.test.ts
 *
 * Invalidation is the fragile part of the hot-path caches: a wrong prefix
 * leaves a muted user talking. These tests pin the key shapes both invalidators
 * must honour.
 *
 * @author **Carlos G**
 * @created 2026-12-08
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  MiddlewareCache,
  MiddlewareCacheManager,
} from '../../src/middlewares/MiddlewareCache.js';

describe('MiddlewareCacheManager', () => {
  let cache: MiddlewareCacheManager;

  beforeEach(() => {
    cache = MiddlewareCacheManager.getInstance();
    cache.clear();
  });

  it('invalidates every mute entry for one user regardless of the group', () => {
    cache.userMuted.set('group-a@g.us:user@s.whatsapp.net', { value: true });
    cache.userMuted.set('group-b@g.us:user@s.whatsapp.net', { value: false });
    cache.userMuted.set('group-a@g.us:other@s.whatsapp.net', { value: true });

    cache.invalidateUser('user@s.whatsapp.net');

    expect(cache.userMuted.has('group-a@g.us:user@s.whatsapp.net')).toBe(false);
    expect(cache.userMuted.has('group-b@g.us:user@s.whatsapp.net')).toBe(false);
    expect(cache.userMuted.has('group-a@g.us:other@s.whatsapp.net')).toBe(true);
  });

  it('invalidates every mute entry for one group regardless of the user', () => {
    cache.userMuted.set('group-a@g.us:user@s.whatsapp.net', { value: true });
    cache.userMuted.set('group-a@g.us:other@s.whatsapp.net', { value: false });
    cache.userMuted.set('group-b@g.us:user@s.whatsapp.net', { value: true });

    cache.invalidateGroup('group-a@g.us');

    expect(cache.userMuted.has('group-a@g.us:user@s.whatsapp.net')).toBe(false);
    expect(cache.userMuted.has('group-a@g.us:other@s.whatsapp.net')).toBe(false);
    expect(cache.userMuted.has('group-b@g.us:user@s.whatsapp.net')).toBe(true);
  });
});

describe('MiddlewareCache TTL', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not extend an entry lifetime when it is read', () => {
    vi.useFakeTimers();
    const cache = new MiddlewareCache({ maxSize: 10, ttlMs: 100, updateAgeOnGet: false });
    cache.set('key', { value: true });

    vi.advanceTimersByTime(60);
    expect(cache.get('key')).toEqual({ value: true });

    vi.advanceTimersByTime(60);
    expect(cache.get('key')).toBeUndefined();
  });
});

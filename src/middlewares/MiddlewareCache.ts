/**
 * MiddlewareCache.ts
 *
 * Short-lived caches used by the middleware chain, separate from the main
 * CacheManager.
 *
 * These hold data that middleware needs on *every* message (mute flags, admin
 * -only mode, permissions). Reading them from the database each time would add a
 * query to the hot path, so they are cached aggressively here and invalidated
 * explicitly whenever settings change.
 *
 * @author **Carlos G**
 * @github carlosgarcia-tech
 * @tiktok carlos.grcia0
 * @instagram carlos.gxv
 * @created 2026-03-16
 */

import { LRUCache } from 'lru-cache';

interface MiddlewareCacheOptions {
  /** Maximum entries before LRU eviction. */
  maxSize: number;
  /** Entry lifetime in milliseconds. */
  ttlMs: number;
  /**
   * Whether reading an entry restarts its TTL. Defaults to true for caches
   * keyed by an external lifetime; mute entries set it false so a chatty user
   * cannot keep an expired mute alive by reading it.
   */
  updateAgeOnGet?: boolean;
}

/** Generic bounded cache wrapper; values are stored untyped for reuse. */
export class MiddlewareCache {
  private cache: LRUCache<string, {}>;

  constructor(options: MiddlewareCacheOptions) {
    this.cache = new LRUCache<string, {}>({
      max: options.maxSize,
      ttl: options.ttlMs,
      updateAgeOnGet: options.updateAgeOnGet ?? true,
      allowStale: false,
      // lru-cache defaults to performance.now(), which fake timers cannot
      // advance because the module captures the real object at import time.
      // Date.now() is what starts already use and keeps TTLs testable.
      perf: Date,
    });
  }

  get<T extends {}>(key: string): T | undefined {
    return this.cache.get(key) as T | undefined;
  }

  set<T extends {}>(key: string, value: T, opts?: { ttlMs?: number }): void {
    this.cache.set(key, value, opts?.ttlMs !== undefined ? { ttl: opts.ttlMs } : undefined);
  }

  has(key: string): boolean {
    return this.cache.has(key);
  }

  delete(key: string): void {
    this.cache.delete(key);
  }

  /**
   * Drops every entry whose key starts with `prefix`.
   * Used to invalidate all entries belonging to a group or user at once.
   */
  invalidateByPrefix(prefix: string): void {
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) {
        this.cache.delete(key);
      }
    }
  }

  /**
   * Drops every entry whose key ends with `suffix`. Cache keys are usually
   * `${chatJid}:${userJid}`, so user-wide invalidation needs the suffix form.
   */
  invalidateBySuffix(suffix: string): void {
    for (const key of this.cache.keys()) {
      if (key.endsWith(suffix)) {
        this.cache.delete(key);
      }
    }
  }

  clear(): void {
    this.cache.clear();
  }

  size(): number {
    return this.cache.size;
  }
}

/** Owns one cache per concern, with the TTL that suits each. */
export class MiddlewareCacheManager {
  private static instance: MiddlewareCacheManager;

  /** Mute flags. Long TTL: changes go through explicit invalidation. */
  readonly userMuted: MiddlewareCache;
  /** Resolved permissions. Short TTL, so demotions take effect quickly. */
  readonly userPermissions: MiddlewareCache;

  private constructor() {
    this.userMuted = new MiddlewareCache({
      maxSize: 500,
      ttlMs: 24 * 60 * 60 * 1000,
      // A positive entry expires at the mute's remaining time; refreshing it
      // on every message would extend the mute for as long as the user talks.
      updateAgeOnGet: false,
    });

    this.userPermissions = new MiddlewareCache({
      maxSize: 300,
      ttlMs: 60 * 1000,
    });
  }

  static getInstance(): MiddlewareCacheManager {
    if (!MiddlewareCacheManager.instance) {
      MiddlewareCacheManager.instance = new MiddlewareCacheManager();
    }
    return MiddlewareCacheManager.instance;
  }

  invalidateGroup(groupJid: string): void {
    this.userMuted.invalidateByPrefix(groupJid + ':');
  }

  invalidateUser(userJid: string): void {
    // Mute keys are `${chatJid}:${userJid}`, so the user is the suffix.
    this.userMuted.invalidateBySuffix(':' + userJid);
    this.userPermissions.invalidateBySuffix(':' + userJid);
  }

  invalidateAll(): void {
    this.userMuted.clear();
    this.userPermissions.clear();
  }

  clear(): void {
    this.invalidateAll();
  }
}

export const middlewareCache = MiddlewareCacheManager.getInstance();

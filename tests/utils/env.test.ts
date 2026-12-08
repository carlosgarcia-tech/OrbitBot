/**
 * env.test.ts
 *
 * Tests for the real environment schema, including the removal of the JSON
 * backend. `parseEnv` takes an explicit map so each case is independent of the
 * process environment and of `.env` contents.
 *
 * @author **Carlos G**
 */

import { describe, expect, it } from 'vitest';
import { parseEnv } from '../../src/config/env.js';

describe('environment schema', () => {
  it('applies the documented defaults when the environment is empty', () => {
    const result = parseEnv({});

    expect(result.BOT_NAME).toBe('OrbitBot');
    expect(result.BOT_PREFIX).toBe('.');
    expect(result.DB_TYPE).toBe('sqlite');
    expect(result.MAX_RECONNECT_ATTEMPTS).toBe(10);
    expect(result.AUTO_RECONNECT).toBe(true);
    expect(result.CACHE_ENABLED).toBe(true);
    expect(result.LOG_LEVEL).toBe('debug');
  });

  it('accepts the supported database backends', () => {
    expect(parseEnv({ DB_TYPE: 'sqlite' }).DB_TYPE).toBe('sqlite');
    expect(parseEnv({ DB_TYPE: 'mongodb' }).DB_TYPE).toBe('mongodb');
  });

  it('selects the sticker engine and falls back to TS for unknown values', () => {
    expect(parseEnv({}).STICKER_ENGINE).toBe('ts');
    expect(parseEnv({ STICKER_ENGINE: 'rust' }).STICKER_ENGINE).toBe('rust');
    expect(parseEnv({ STICKER_ENGINE: ' RUST ' }).STICKER_ENGINE).toBe('rust');
    expect(parseEnv({ STICKER_ENGINE: 'wasm' }).STICKER_ENGINE).toBe('ts');
  });

  it('selects the TTS engine and falls back to TS for unknown values', () => {
    expect(parseEnv({}).TTS_ENGINE).toBe('ts');
    expect(parseEnv({ TTS_ENGINE: 'rust' }).TTS_ENGINE).toBe('rust');
    expect(parseEnv({ TTS_ENGINE: ' RUST ' }).TTS_ENGINE).toBe('rust');
    expect(parseEnv({ TTS_ENGINE: 'edge' }).TTS_ENGINE).toBe('ts');
  });

  it('validates the TTS character cap', () => {
    expect(parseEnv({}).TTS_MAX_TEXT_LENGTH).toBe(1500);
    expect(parseEnv({ TTS_MAX_TEXT_LENGTH: '2000' }).TTS_MAX_TEXT_LENGTH).toBe(2000);
    expect(parseEnv({ TTS_MAX_TEXT_LENGTH: '99' }).TTS_MAX_TEXT_LENGTH).toBe(1500);
    expect(parseEnv({ TTS_MAX_TEXT_LENGTH: '5001' }).TTS_MAX_TEXT_LENGTH).toBe(1500);
    expect(parseEnv({ TTS_MAX_TEXT_LENGTH: 'nope' }).TTS_MAX_TEXT_LENGTH).toBe(1500);
  });

  it('falls back to SQLite for the removed json backend', () => {
    expect(parseEnv({ DB_TYPE: 'json' }).DB_TYPE).toBe('sqlite');
  });

  it('falls back to SQLite for an unknown backend instead of crashing', () => {
    expect(parseEnv({ DB_TYPE: 'postgres' }).DB_TYPE).toBe('sqlite');
  });

  it('trims and lowercases enum values', () => {
    expect(parseEnv({ DB_TYPE: ' MONGODB ', LOG_LEVEL: ' WARN ' })).toMatchObject({
      DB_TYPE: 'mongodb',
      LOG_LEVEL: 'warn',
    });
  });

  it('overrides defaults with explicit values', () => {
    const result = parseEnv({
      BOT_NAME: 'CustomBot',
      BOT_PREFIX: '!',
      MAX_RECONNECT_ATTEMPTS: '20',
      AUTO_RECONNECT: 'false',
      CACHE_ENABLED: 'false',
      LOG_LEVEL: 'debug',
    });

    expect(result).toMatchObject({
      BOT_NAME: 'CustomBot',
      BOT_PREFIX: '!',
      MAX_RECONNECT_ATTEMPTS: 20,
      AUTO_RECONNECT: false,
      CACHE_ENABLED: false,
      LOG_LEVEL: 'debug',
    });
  });

  it('transforms comma-separated owner lists', () => {
    expect(parseEnv({ OWNERS: '123,456,789' }).OWNERS).toEqual(['123', '456', '789']);
    expect(parseEnv({ OWNERS: '' }).OWNERS).toEqual([]);
  });

  it('falls back to the default for invalid integers and log levels', () => {
    const result = parseEnv({ MAX_RECONNECT_ATTEMPTS: 'nope', LOG_LEVEL: 'verbose' });

    expect(result.MAX_RECONNECT_ATTEMPTS).toBe(10);
    expect(result.LOG_LEVEL).toBe('debug');
  });

  it('ignores removed options so stale .env files do not show phantom config', () => {
    const removed = [
      'GEMINI_API_KEY',
      'CONNECT_TIMEOUT',
      'KEEP_ALIVE_INTERVAL',
      'RETRY_DELAY',
      'DB_CACHE_MAX_SIZE',
      'DB_SAVE_DELAY',
      'DB_FORCE_SAVE_INTERVAL',
      'PREFIX',
    ];
    const stale = Object.fromEntries(removed.map(name => [name, 'x']));
    const result = parseEnv(stale as NodeJS.ProcessEnv);

    for (const name of removed) expect(name in result).toBe(false);
  });

  it('has no hardcoded owner fallback', () => {
    const result = parseEnv({});

    expect(result.OWNERS).toEqual([]);
    expect(result.OWNER_JID).toBe('');
    expect(result.OWNER_JIDS).toEqual([]);
  });
});

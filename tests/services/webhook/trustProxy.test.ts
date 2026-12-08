/**
 * trustProxy.test.ts
 *
 * `PANEL_TRUST_PROXY` decides whether the rate limiter sees the real client IP.
 * The default must stay off, and `true` must not become Express's "trust every
 * hop" mode, which lets clients forge `X-Forwarded-For`.
 *
 * @author **Carlos G**
 */

import { afterEach, describe, expect, it } from 'vitest';
import { parseTrustProxy } from '../../../src/services/webhook/trustProxy.js';
import { buildDefaultConfig } from '../../../src/services/webhook/PanelServer.js';

describe('parseTrustProxy', () => {
  it('is disabled by default', () => {
    expect(parseTrustProxy(undefined)).toBe(false);
    expect(parseTrustProxy('')).toBe(false);
    expect(parseTrustProxy('false')).toBe(false);
    expect(parseTrustProxy('0')).toBe(false);
  });

  it('maps true to a single trusted hop instead of trusting everything', () => {
    expect(parseTrustProxy('true')).toBe(1);
    expect(parseTrustProxy(' TRUE ')).toBe(1);
  });

  it('accepts an explicit hop count', () => {
    expect(parseTrustProxy('2')).toBe(2);
  });

  it('passes Express presets and subnet lists through', () => {
    expect(parseTrustProxy('loopback')).toBe('loopback');
    expect(parseTrustProxy('uniquelocal')).toBe('uniquelocal');
    expect(parseTrustProxy('10.0.0.0/8, 192.168.0.0/16')).toBe('10.0.0.0/8,192.168.0.0/16');
  });

  it('falls back to disabled for an empty list', () => {
    expect(parseTrustProxy(' , ')).toBe(false);
  });
});

describe('panel trust proxy config', () => {
  const original = process.env.PANEL_TRUST_PROXY;

  afterEach(() => {
    if (original === undefined) delete process.env.PANEL_TRUST_PROXY;
    else process.env.PANEL_TRUST_PROXY = original;
  });

  it('reads PANEL_TRUST_PROXY', () => {
    process.env.PANEL_TRUST_PROXY = 'true';
    expect(buildDefaultConfig().trustProxy).toBe(1);
  });

  it('stays disabled when unset', () => {
    delete process.env.PANEL_TRUST_PROXY;
    expect(buildDefaultConfig().trustProxy).toBe(false);
  });
});

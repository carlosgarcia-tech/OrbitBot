/**
 * corsPolicy.test.ts
 *
 * Unit tests for the panel CORS allow-list: parsing, same-origin defaults and
 * explicit wildcard opt-in.
 *
 * @author **Carlos G**
 */

import { describe, expect, it } from 'vitest';
import { isOriginAllowed, parseAllowedOrigins } from '../../../src/services/webhook/corsPolicy.js';

describe('parseAllowedOrigins', () => {
  it('returns an empty list when the value is missing', () => {
    expect(parseAllowedOrigins(undefined)).toEqual([]);
  });

  it('returns an empty list when the value is blank', () => {
    expect(parseAllowedOrigins('   ')).toEqual([]);
  });

  it('splits, trims and drops empty entries', () => {
    expect(parseAllowedOrigins(' https://a.example , ,https://b.example ')).toEqual([
      'https://a.example',
      'https://b.example',
    ]);
  });

  it('de-duplicates repeated origins', () => {
    expect(parseAllowedOrigins('https://a.example,https://a.example')).toEqual([
      'https://a.example',
    ]);
  });

  it('preserves the explicit wildcard entry', () => {
    expect(parseAllowedOrigins('*')).toEqual(['*']);
  });
});

describe('isOriginAllowed', () => {
  it('allows requests without an Origin header', () => {
    expect(isOriginAllowed(undefined, [])).toBe(true);
  });

  it('rejects a cross-origin request when nothing is configured', () => {
    expect(isOriginAllowed('https://evil.example', [])).toBe(false);
  });

  it('allows an origin present in the allow-list', () => {
    expect(isOriginAllowed('https://panel.example', ['https://panel.example'])).toBe(true);
  });

  it('rejects an origin missing from the allow-list', () => {
    expect(isOriginAllowed('https://evil.example', ['https://panel.example'])).toBe(false);
  });

  it('allows any origin when the wildcard is configured', () => {
    expect(isOriginAllowed('https://anything.example', ['*'])).toBe(true);
  });
});

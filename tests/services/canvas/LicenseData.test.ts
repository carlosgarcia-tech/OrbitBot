/**
 * LicenseData.test.ts
 *
 * Pins the deterministic license filler: a stable UUID, the phone-prefix to
 * city mapping, coherent date formatting and the fill/fallback rules for the
 * physical attributes.
 *
 * @author **Carlos G**
 */

import { describe, expect, it } from 'vitest';
import {
  buildLicenseData,
  DEFAULT_LOCALE,
  deriveUuid,
  formatLicenseDate,
  resolveLocale,
} from '@/services/canvas/LicenseData.js';

const ISSUED_AT = new Date(2026, 11, 9).getTime();

function parseLicenseDate(value: string): Date {
  const [day, month, year] = value.split('/').map(Number);
  return new Date(year, month - 1, day);
}

describe('deriveUuid', () => {
  it('returns the same UUID v5-shaped value for the same seed', () => {
    const first = deriveUuid('5215512345678@s.whatsapp.net');
    const second = deriveUuid('5215512345678@s.whatsapp.net');

    expect(first).toBe(second);
    expect(first).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-5[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/);
  });

  it('changes when the seed changes', () => {
    expect(deriveUuid('user-a')).not.toBe(deriveUuid('user-b'));
  });
});

describe('resolveLocale', () => {
  it('maps a Mexican prefix to Mexico City', () => {
    expect(resolveLocale('5215512345678')).toMatchObject({
      city: 'CDMX',
      region: 'CDMX',
      county: 'CMX',
    });
  });

  it('maps a US/Canada prefix to the Hawaii template locale', () => {
    expect(resolveLocale('18085550100')).toMatchObject({
      city: 'HONOLULU',
      region: 'HI',
    });
  });

  it('maps other prefixes to their own city', () => {
    expect(resolveLocale('5491123456789').city).toBe('BUENOS AIRES');
    expect(resolveLocale('5511999999999').city).toBe('SAO PAULO');
    expect(resolveLocale('447700900123').city).toBe('LONDON');
  });

  it('falls back to Hawaii when the phone is missing or unknown', () => {
    expect(resolveLocale(undefined)).toBe(DEFAULT_LOCALE);
    expect(resolveLocale('')).toBe(DEFAULT_LOCALE);
    expect(resolveLocale('9991234567')).toBe(DEFAULT_LOCALE);
  });
});

describe('formatLicenseDate', () => {
  it('formats as DD/MM/YYYY with zero padding', () => {
    expect(formatLicenseDate(new Date(2026, 0, 5))).toBe('05/01/2026');
    expect(formatLicenseDate(new Date(2026, 11, 31))).toBe('31/12/2026');
  });
});

describe('buildLicenseData', () => {
  it('is stable for the same seed and phone', () => {
    const input = { seed: 'user-1', phone: '5215512345678', issuedAt: ISSUED_AT };
    expect(buildLicenseData(input)).toEqual(buildLicenseData(input));
  });

  it('changes the filler when the seed changes', () => {
    const base = buildLicenseData({ seed: 'user-1', phone: '52155', issuedAt: ISSUED_AT });
    const other = buildLicenseData({ seed: 'user-2', phone: '52155', issuedAt: ISSUED_AT });

    expect(other).not.toEqual(base);
  });

  it('prints the issue date, an expiry after it and a birth date before it', () => {
    const data = buildLicenseData({ seed: 'user-1', phone: '52155', issuedAt: ISSUED_AT });

    expect(data.issue).toBe('09/12/2026');
    expect(parseLicenseDate(data.exp).getTime()).toBeGreaterThan(
      parseLicenseDate(data.issue).getTime(),
    );
    expect(parseLicenseDate(data.dob).getTime()).toBeLessThan(
      parseLicenseDate(data.issue).getTime(),
    );
    for (const value of [data.dob, data.exp, data.issue]) {
      expect(value).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
    }
  });

  it('derives the address and city/state from the phone locale', () => {
    const data = buildLicenseData({ seed: 'user-1', phone: '5215512345678', issuedAt: ISSUED_AT });
    const locale = resolveLocale('5215512345678');

    expect(data.address).toMatch(/^\d{3,4} .+/);
    expect(locale.streets.some(street => data.address.endsWith(street))).toBe(true);
    expect(data.cityState).toBe('CDMX, CDMX 06600');
    expect(data.cty).toBe('CMX');
  });

  it('fills physical attributes within plausible license values', () => {
    const data = buildLicenseData({ seed: 'user-1', phone: '52155', issuedAt: ISSUED_AT });
    const height = data.ht.match(/^([5-6])'(\d{2})"$/);

    expect(height).not.toBeNull();
    expect(Number(data.wt)).toBeGreaterThanOrEqual(110);
    expect(Number(data.wt)).toBeLessThanOrEqual(250);
    expect(['BLK', 'BRN', 'BLD', 'RED', 'GRY']).toContain(data.hair);
    expect(['BRN', 'BLU', 'GRN', 'HAZ', 'GRY']).toContain(data.eyes);
    expect(['M', 'F']).toContain(data.sex);
    expect(data.class).toBe('3');
    expect(['NONE', 'A']).toContain(data.restr);
    expect(['NONE', 'M']).toContain(data.endorse);
  });
});

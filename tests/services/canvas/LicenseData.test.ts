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
import {
  findCountryByPhone,
  getStates,
  normalizeDialPhone,
} from '@/services/canvas/CountryCatalog.js';

const ISSUED_AT = new Date(2026, 11, 9).getTime();

const upper = (value: string): string =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();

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
  it('takes the country, state and street from the Americas catalog', () => {
    const phone = '5215512345678';
    const country = findCountryByPhone(phone);

    expect(country?.iso2).toBe('MX');
    const locale = resolveLocale(phone, 'user-1');
    const stateNames = getStates(country!.id).map(state => upper(state.name));

    expect(stateNames).toContain(locale.city);
    expect(locale.region).toMatch(/^[A-Z]{2,4}$/);
    expect(locale.streets).toHaveLength(1);
    expect(locale.streets[0]).toBe(locale.streets[0].toUpperCase());
  });

  it('is stable for the same seed', () => {
    expect(resolveLocale('5215512345678', 'user-1')).toEqual(
      resolveLocale('5215512345678', 'user-1'),
    );
  });

  it('gives a +505 number a Nicaraguan address, never Hawaii', () => {
    const phone = '50588888888';
    const nicaragua = findCountryByPhone(phone);

    expect(nicaragua).toMatchObject({ iso2: 'NI', name: 'Nicaragua' });
    const locale = resolveLocale(phone, 'user-1');
    const stateNames = getStates(nicaragua!.id).map(state => upper(state.name));
    expect(stateNames).toContain(locale.city);
    expect(locale.region).not.toBe('HI');
  });

  it('picks a +52 state from the Mexican catalog instead of always CDMX', () => {
    const phone = '529516526675';
    const mexico = findCountryByPhone(phone);

    expect(getStates(mexico!.id)).toHaveLength(32);
    const locale = resolveLocale(phone, '529516526675@s.whatsapp.net');
    expect(getStates(mexico!.id).map(state => upper(state.name))).toContain(locale.city);
  });

  it('uses the area code to tell +1 countries apart', () => {
    expect(findCountryByPhone('12425550100')?.iso2).toBe('BS');
    expect(resolveLocale('12425550100', 'user-1').region).toMatch(/^[A-Z]{2,4}$/);
    expect(findCountryByPhone('17875550100')?.iso2).toBe('PR');
  });

  it('drops the legacy Mexican mobile prefix before matching', () => {
    expect(normalizeDialPhone('5219516526675')).toBe('529516526675');
    expect(findCountryByPhone('5219516526675')?.iso2).toBe('MX');
  });

  it('falls back to the static table outside the Americas', () => {
    expect(resolveLocale('447700900123', 'user-1').city).toBe('LONDON');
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
    const locale = resolveLocale('5215512345678', 'user-1');

    expect(data.address).toMatch(/^\d{3,4} .+/);
    expect(data.address.endsWith(locale.streets[0])).toBe(true);
    expect(data.cityState).toBe(`${locale.city}, ${locale.region} ${locale.postal}`);
    expect(data.cty).toBe(locale.county);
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

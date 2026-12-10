/**
 * CountryCatalog.test.ts
 *
 * The profile license draws an address in the country the phone belongs to.
 * These tests pin the calling-code matching, including the area codes that
 * disambiguate countries sharing `+1`, and the Mexican legacy prefix.
 *
 * @author **Carlos G**
 */

import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  findCountryByPhone,
  getStates,
  normalizeDialPhone,
  resetCountryCatalog,
} from '@/services/canvas/CountryCatalog.js';

const originalPath = process.env.AMERICAS_JSON_PATH;

afterEach(() => {
  if (originalPath === undefined) delete process.env.AMERICAS_JSON_PATH;
  else process.env.AMERICAS_JSON_PATH = originalPath;
  resetCountryCatalog();
});

describe('CountryCatalog', () => {
  it('finds Mexico from a plain and a legacy WhatsApp phone', () => {
    expect(findCountryByPhone('529516526675')?.iso2).toBe('MX');
    expect(findCountryByPhone('5219516526675')?.iso2).toBe('MX');
  });

  it('finds Nicaragua and Costa Rica from their calling codes', () => {
    expect(findCountryByPhone('50588888888')).toMatchObject({ iso2: 'NI', name: 'Nicaragua' });
    expect(findCountryByPhone('50688888888')?.iso2).toBe('CR');
    expect(findCountryByPhone('50488888888')?.iso2).toBe('HN');
  });

  it('uses the area code to tell +1 countries apart', () => {
    expect(findCountryByPhone('12425550100')?.iso2).toBe('BS');
    expect(findCountryByPhone('17875550100')?.iso2).toBe('PR');
  });

  it('defaults +1 numbers without a known area code to the United States', () => {
    expect(findCountryByPhone('12125550100')?.iso2).toBe('US');
  });

  it('returns null outside the Americas', () => {
    expect(findCountryByPhone('447700900123')).toBeNull();
    expect(findCountryByPhone('')).toBeNull();
  });

  it('normalises the legacy Mexican mobile prefix', () => {
    expect(normalizeDialPhone('+52 1 951 652 6675')).toBe('529516526675');
    expect(normalizeDialPhone('529516526675')).toBe('529516526675');
    expect(normalizeDialPhone('12125550100')).toBe('12125550100');
  });

  it('exposes states with their streets', () => {
    const mexico = findCountryByPhone('529516526675');
    const states = getStates(mexico!.id);

    expect(states.length).toBeGreaterThan(0);
    expect(states.every(state => state.streets.length > 0)).toBe(true);
    expect(getStates(-1)).toEqual([]);
  });

  it('loads a catalog from AMERICAS_JSON_PATH when the default is shadowed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orbit-catalog-'));
    const file = join(dir, 'americas.json');
    writeFileSync(
      file,
      JSON.stringify({
        countries: [
          {
            iso2: 'XX',
            name_es: 'Testlandia',
            lada: '+999',
            area_codes: [],
            states: [{ code: 'XX-01', name: 'Capital', streets: ['Main Street'] }],
          },
        ],
      }),
    );

    process.env.AMERICAS_JSON_PATH = file;
    resetCountryCatalog();

    try {
      const country = findCountryByPhone('9991234567');
      expect(country).toMatchObject({ iso2: 'XX', name: 'Testlandia' });
      expect(getStates(country!.id)[0]).toMatchObject({
        name: 'Capital',
        streets: ['Main Street'],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

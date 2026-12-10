/**
 * CountryCatalog.ts
 *
 * Read-only view of `data/americas.sqlite`: every American country with its
 * calling code (`lada`), the area codes that disambiguate countries sharing one
 * (`+1`), and the states and streets used to fill an address.
 *
 * The database is optional. When the file is missing or unreadable the catalog
 * reports "unavailable" and callers fall back to the static locales, so a bad
 * deploy degrades the license card instead of breaking `!profile`.
 *
 * @author **Carlos G**
 */

import { DatabaseSync } from 'node:sqlite';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { logger } from '@/utils/logger.js';

/** One country row, with its calling code already reduced to digits. */
export interface CountryRecord {
  id: number;
  iso2: string;
  name: string;
  /** Calling code digits, without the leading `+` (e.g. `52`). */
  lada: string;
  /** Area codes that share `lada` (`+1`), without the leading `1`. */
  areaCodes: string[];
}

/** One state/province and the street names that belong to it. */
export interface StateRecord {
  id: number;
  code: string | null;
  name: string;
  streets: string[];
}

interface CountryCatalogData {
  countries: CountryRecord[];
  statesByCountry: Map<number, StateRecord[]>;
}

interface CountryRow {
  id: number;
  iso2: string;
  name: string;
  lada: string;
  area_codes: string | null;
}

interface StateRow {
  id: number;
  code: string | null;
  name: string;
  country_id: number;
  street: string | null;
}

const DB_FILE = 'americas.sqlite';
const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** `undefined` = not loaded yet, `null` = unavailable, otherwise the catalog. */
let cache: CountryCatalogData | null | undefined;

/** Strips everything that is not a digit. */
function digits(value: string | null | undefined): string {
  return (value ?? '').replace(/\D/g, '');
}

/** Locates the catalog across the Docker and checkout layouts. */
function databasePath(): string | null {
  const candidates = [
    process.env.AMERICAS_DB_PATH,
    path.join('/app', 'data', DB_FILE),
    path.join(process.cwd(), 'data', DB_FILE),
    path.join(process.cwd(), DB_FILE),
    path.join(__dirname, '..', '..', '..', 'data', DB_FILE),
  ].filter((value): value is string => Boolean(value));

  return candidates.find(candidate => fs.existsSync(candidate)) ?? null;
}

function load(): CountryCatalogData | null {
  if (cache !== undefined) return cache;

  const file = databasePath();
  if (!file) {
    logger.warn({ context: 'CountryCatalog', message: `No se encontró ${DB_FILE}` });
    cache = null;
    return cache;
  }

  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const countryRows = db
      .prepare('SELECT id, iso2, name_es AS name, lada, area_codes FROM countries')
      .all() as unknown as CountryRow[];
    const stateRows = db
      .prepare(
        `SELECT s.id, s.code, s.name, s.country_id, st.name AS street
           FROM states s
           LEFT JOIN streets st ON st.state_id = s.id
          ORDER BY s.id`,
      )
      .all() as unknown as StateRow[];

    const statesByCountry = new Map<number, StateRecord[]>();
    const statesById = new Map<number, StateRecord>();
    for (const row of stateRows) {
      let state = statesById.get(row.id);
      if (!state) {
        state = { id: row.id, code: row.code, name: row.name, streets: [] };
        statesById.set(row.id, state);
        const list = statesByCountry.get(row.country_id) ?? [];
        list.push(state);
        statesByCountry.set(row.country_id, list);
      }
      if (row.street) state.streets.push(row.street);
    }

    cache = {
      countries: countryRows.map(row => ({
        id: row.id,
        iso2: row.iso2,
        name: row.name,
        lada: digits(row.lada),
        areaCodes: digits(row.area_codes)
          ? (row.area_codes ?? '').split(',').map(digits).filter(Boolean)
          : [],
      })),
      statesByCountry,
    };
    return cache;
  } catch (error) {
    logger.warn({ context: 'CountryCatalog', message: `No se pudo leer ${DB_FILE}`, error });
    cache = null;
    return cache;
  } finally {
    db?.close();
  }
}

/**
 * Normalises a phone to the shape the catalog compares.
 *
 * Mexican WhatsApp numbers keep the legacy `521…` mobile prefix while the
 * country calling code is `52`; the extra `1` is dropped so the number matches
 * the country row.
 */
export function normalizeDialPhone(phone: string): string {
  const value = digits(phone);
  if (value.length === 13 && value.startsWith('521')) return `52${value.slice(3)}`;
  return value;
}

/** US and Canada share `+1`; when no area code disambiguates, prefer the US. */
function tieBreakPriority(country: CountryRecord): number {
  if (country.iso2 === 'US') return 2;
  if (country.iso2 === 'CA') return 1;
  return 0;
}

/**
 * Finds the country a phone belongs to. Matches the longest calling-code
 * prefix, and uses the area code for countries that share one (`+1`).
 */
export function findCountryByPhone(phone: string): CountryRecord | null {
  const data = load();
  if (!data) return null;

  const value = normalizeDialPhone(phone);
  if (!value) return null;

  let best: CountryRecord | null = null;
  let bestLength = 0;
  let bestPriority = -1;

  for (const country of data.countries) {
    const codes =
      country.areaCodes.length > 0
        ? country.areaCodes.map(areaCode => `${country.lada}${areaCode}`)
        : [country.lada];

    for (const code of codes) {
      if (!code || !value.startsWith(code)) continue;
      const priority = tieBreakPriority(country);
      if (code.length > bestLength || (code.length === bestLength && priority > bestPriority)) {
        best = country;
        bestLength = code.length;
        bestPriority = priority;
      }
    }
  }

  return best;
}

/** States of a country, each with its street names. */
export function getStates(countryId: number): StateRecord[] {
  return load()?.statesByCountry.get(countryId) ?? [];
}

/** Test hook: drops the cached catalog so a swapped file can be re-read. */
export function resetCountryCatalog(): void {
  cache = undefined;
}

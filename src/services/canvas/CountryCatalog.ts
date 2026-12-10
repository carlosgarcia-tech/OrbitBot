/**
 * CountryCatalog.ts
 *
 * Read-only view of `data/americas.json`: every American country with its
 * calling code (`lada`), the area codes that disambiguate countries sharing one
 * (`+1`), and the states and streets used to fill an address.
 *
 * The catalog is a plain JSON file so it loads on any Node version and ships
 * with the checkout/image. It is optional: when it is missing or unreadable the
 * catalog reports "unavailable" and callers fall back to the static locales, so
 * a bad deploy degrades the license card instead of breaking `!profile`.
 *
 * @author **Carlos G**
 */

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

interface RawCountry {
  iso2?: string;
  name_es?: string;
  name_en?: string;
  lada?: string;
  area_codes?: string[];
  states?: RawState[];
}

interface RawState {
  code?: string | null;
  name?: string;
  streets?: string[];
}

const JSON_FILE = 'americas.json';
const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** `undefined` = not loaded yet, `null` = unavailable, otherwise the catalog. */
let cache: CountryCatalogData | null | undefined;

/** Strips everything that is not a digit. */
function digits(value: string | null | undefined): string {
  return (value ?? '').replace(/\D/g, '');
}

/** Locates the catalog across the Docker and checkout layouts. */
function catalogCandidates(): string[] {
  return [
    process.env.AMERICAS_JSON_PATH,
    // Docker: `static/` is not covered by the `orbit_database` volume, unlike
    // `/app/data`, which is mounted over a named volume on existing deploys.
    path.join('/app', 'static', JSON_FILE),
    path.join('/app', 'data', JSON_FILE),
    path.join(process.cwd(), 'data', JSON_FILE),
    path.join(process.cwd(), JSON_FILE),
    path.join(__dirname, '..', '..', '..', 'data', JSON_FILE),
    path.join(__dirname, '..', '..', '..', 'static', JSON_FILE),
  ].filter((value): value is string => Boolean(value));
}

function load(): CountryCatalogData | null {
  if (cache !== undefined) return cache;

  const candidates = catalogCandidates();
  const file = candidates.find(candidate => fs.existsSync(candidate));
  if (!file) {
    logger.warn({
      context: 'CountryCatalog',
      message: `No se encontró ${JSON_FILE}`,
      candidates,
      cwd: process.cwd(),
      dirname: __dirname,
    });
    cache = null;
    return cache;
  }

  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { countries?: RawCountry[] };
    cache = buildCatalog(parsed);
    if (!cache) {
      logger.warn({
        context: 'CountryCatalog',
        message: `${JSON_FILE} no tiene países válidos`,
        file,
      });
      return cache;
    }

    const states = [...cache.statesByCountry.values()].reduce((sum, list) => sum + list.length, 0);
    logger.info({
      context: 'CountryCatalog',
      message: `Catálogo cargado desde ${file}`,
      countries: cache.countries.length,
      states,
    });
    return cache;
  } catch (error) {
    logger.warn({
      context: 'CountryCatalog',
      message: `No se pudo leer ${JSON_FILE}`,
      file,
      error,
    });
    cache = null;
    return cache;
  }
}

/** Turns one raw country (and its states) into the in-memory shape. */
function buildCatalog(payload: { countries?: RawCountry[] }): CountryCatalogData | null {
  if (!Array.isArray(payload.countries)) return null;

  const countries: CountryRecord[] = [];
  const statesByCountry = new Map<number, StateRecord[]>();
  let stateId = 0;

  payload.countries.forEach((raw, index) => {
    if (!raw?.iso2 || !raw.lada) return;

    const id = index + 1;
    countries.push({
      id,
      iso2: raw.iso2.toUpperCase(),
      name: raw.name_es ?? raw.name_en ?? raw.iso2,
      lada: digits(raw.lada),
      areaCodes: (raw.area_codes ?? []).map(digits).filter(Boolean),
    });

    const states: StateRecord[] = [];
    for (const state of raw.states ?? []) {
      if (!state?.name) continue;
      stateId += 1;
      states.push({
        id: stateId,
        code: state.code ?? null,
        name: state.name.trim(),
        streets: (state.streets ?? []).filter(Boolean),
      });
    }
    statesByCountry.set(id, states);
  });

  return countries.length > 0 ? { countries, statesByCountry } : null;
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

/** Hides most of the number so diagnostics never log a full phone. */
function maskPhone(value: string): string {
  if (value.length <= 5) return value;
  return `${value.slice(0, 3)}${'*'.repeat(value.length - 5)}${value.slice(-2)}`;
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

  logger.info({
    context: 'CountryCatalog',
    message: `${maskPhone(value)} -> ${best ? `${best.iso2} ${best.name}` : 'sin coincidencia'}`,
  });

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

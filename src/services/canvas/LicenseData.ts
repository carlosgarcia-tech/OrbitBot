/**
 * LicenseData.ts
 *
 * Builds the filler data printed on the `!profile` driver's license: a stable
 * UUID, a coherent birth/issue/expiry date set and deterministic physical
 * attributes. The location is inferred from the phone number's calling code:
 * `data/americas.json` supplies the country, state and street for American
 * numbers, and a static table covers the rest of the world (with Hawaii as the
 * neutral fallback).
 *
 * Every value derived from a seed is stable for the same user: the same JID
 * always produces the same UUID, dates and attributes, so the card does not
 * change between renders.
 *
 * @author **Carlos G**
 */

import { createHash } from 'crypto';
import { findCountryByPhone, getStates } from './CountryCatalog.js';
import { logger } from '@/utils/logger.js';

/** Generic address block for one calling code. */
export interface LicenseLocale {
  city: string;
  region: string;
  postal: string;
  county: string;
  streets: readonly string[];
}

/** Everything the renderer paints on top of the license template. */
export interface LicenseData {
  number: string;
  dob: string;
  exp: string;
  issue: string;
  ht: string;
  wt: string;
  hair: string;
  eyes: string;
  sex: string;
  cty: string;
  class: string;
  restr: string;
  endorse: string;
  address: string;
  cityState: string;
}

export interface LicenseDataInput {
  /** Stable identity used as the random seed, usually the user's JID. */
  seed: string;
  /** Phone number already normalised to digits. */
  phone?: string;
  /** Override the issue date, mostly for tests. Defaults to now. */
  issuedAt?: number;
}

/** The template is a Hawaii license, so Hawaii is the neutral fallback. */
export const DEFAULT_LOCALE: LicenseLocale = {
  city: 'HONOLULU',
  region: 'HI',
  postal: '96815',
  county: 'HON',
  streets: ['KALAKAUA AVE', 'ALA MOANA BLVD', 'WAIKIKI BEACH RD', 'KAPAHULU AVE'],
};

/**
 * Static fallback: calling code -> plausible city, used for countries the
 * Americas catalog does not cover (everything outside the continent). Longest
 * codes are matched first.
 */
export const LOCALES: Readonly<Record<string, LicenseLocale>> = {
  '1': DEFAULT_LOCALE,
  '20': {
    city: 'CAIRO',
    region: 'C',
    postal: '11511',
    county: 'CAI',
    streets: ['TAHRIR SQ', 'CORNICHE EL NIL', 'MOHAMED MAHMOUD ST'],
  },
  '27': {
    city: 'JOHANNESBURG',
    region: 'GP',
    postal: '2001',
    county: 'JHB',
    streets: ['SANDTON DR', 'VILAKAZI ST', 'COMMISSIONER ST'],
  },
  '30': {
    city: 'ATHENS',
    region: 'ATT',
    postal: '10557',
    county: 'ATH',
    streets: ['ERMOU ST', 'PANEPISTIMIOU ST', 'SYNTAGMA SQ'],
  },
  '31': {
    city: 'AMSTERDAM',
    region: 'NH',
    postal: '1012',
    county: 'AMS',
    streets: ['DAMRAK', 'PRINSENGRACHT', 'KALVERSTRAAT'],
  },
  '32': {
    city: 'BRUSSELS',
    region: 'BRU',
    postal: '1000',
    county: 'BRU',
    streets: ['RUE NEUVE', 'AV. LOUISE', 'GRAND PLACE'],
  },
  '33': {
    city: 'PARIS',
    region: 'IDF',
    postal: '75008',
    county: 'PAR',
    streets: ['RUE DE RIVOLI', 'AV. DES CHAMPS-ELYSEES', 'RUE DE LA PAIX'],
  },
  '34': {
    city: 'MADRID',
    region: 'MD',
    postal: '28001',
    county: 'MAD',
    streets: ['CALLE GRAN VIA', 'CALLE ALCALA', 'PASEO DE LA CASTELLANA'],
  },
  '39': {
    city: 'ROME',
    region: 'RM',
    postal: '00184',
    county: 'ROM',
    streets: ['VIA DEL CORSO', 'VIA VENETO', 'VIA NAZIONALE'],
  },
  '41': {
    city: 'ZURICH',
    region: 'ZH',
    postal: '8001',
    county: 'ZRH',
    streets: ['BAHNHOFSTRASSE', 'LIMATQUAI', 'NIEDERDORFSTRASSE'],
  },
  '43': {
    city: 'VIENNA',
    region: 'W',
    postal: '1010',
    county: 'VIE',
    streets: ['KARNTNER STRASSE', 'RINGSTRASSE', 'GRABEN'],
  },
  '44': {
    city: 'LONDON',
    region: 'ENG',
    postal: 'SW1A 1AA',
    county: 'LND',
    streets: ['OXFORD ST', 'BAKER ST', 'THE STRAND'],
  },
  '45': {
    city: 'COPENHAGEN',
    region: 'H',
    postal: '1050',
    county: 'CPH',
    streets: ['STROGET', 'NYHAVN', 'VESTERBROGADE'],
  },
  '46': {
    city: 'STOCKHOLM',
    region: 'AB',
    postal: '11120',
    county: 'STO',
    streets: ['DROTTNINGGATAN', 'KUNGSGATAN', 'HAMNGATAN'],
  },
  '47': {
    city: 'OSLO',
    region: 'OS',
    postal: '0150',
    county: 'OSL',
    streets: ['KARL JOHANS GATE', 'STORGATA', 'AKER BRYGGE'],
  },
  '48': {
    city: 'WARSAW',
    region: 'MZ',
    postal: '00001',
    county: 'WAR',
    streets: ['NOWY SWIAT', 'MARSZALKOWSKA', 'KRAKOWSKIE PRZEDMIESCIE'],
  },
  '49': {
    city: 'BERLIN',
    region: 'BE',
    postal: '10115',
    county: 'BER',
    streets: ['UNTER DEN LINDEN', 'FRIEDRICHSTRASSE', 'ALEXANDERPLATZ'],
  },
  '51': {
    city: 'LIMA',
    region: 'LIM',
    postal: '15001',
    county: 'LIM',
    streets: ['AV. LARCO', 'AV. AREQUIPA', 'JR. DE LA UNION'],
  },
  '52': {
    city: 'CDMX',
    region: 'CDMX',
    postal: '06600',
    county: 'CMX',
    streets: ['AV. REFORMA', 'CALLE INSURGENTES', 'AV. JUAREZ', 'CALLE LIVERPOOL'],
  },
  '54': {
    city: 'BUENOS AIRES',
    region: 'CABA',
    postal: 'C1043',
    county: 'CBA',
    streets: ['AV. CORRIENTES', 'AV. SANTA FE', 'CALLE FLORIDA'],
  },
  '55': {
    city: 'SAO PAULO',
    region: 'SP',
    postal: '01310',
    county: 'SPO',
    streets: ['AV. PAULISTA', 'RUA AUGUSTA', 'AV. BRIG. FARIA LIMA'],
  },
  '56': {
    city: 'SANTIAGO',
    region: 'RM',
    postal: '8320000',
    county: 'RME',
    streets: ['AV. PROVIDENCIA', 'AV. APOQUINDO', 'CALLE HUERFANOS'],
  },
  '57': {
    city: 'BOGOTA',
    region: 'DC',
    postal: '110111',
    county: 'BOG',
    streets: ['CRA. 7', 'CALLE 72', 'AV. CHILE'],
  },
  '58': {
    city: 'CARACAS',
    region: 'DC',
    postal: '1010',
    county: 'CCS',
    streets: ['AV. FRANCISCO DE MIRANDA', 'AV. LECUNA', 'AV. LIBERTADOR'],
  },
  '60': {
    city: 'KUALA LUMPUR',
    region: 'KUL',
    postal: '50000',
    county: 'KUL',
    streets: ['JALAN BUKIT BINTANG', 'JALAN AMPANG', 'JALAN SULTAN ISMAIL'],
  },
  '61': {
    city: 'SYDNEY',
    region: 'NSW',
    postal: '2000',
    county: 'SYD',
    streets: ['GEORGE ST', 'PITT ST', 'MACQUARIE ST'],
  },
  '62': {
    city: 'JAKARTA',
    region: 'JK',
    postal: '10110',
    county: 'JKT',
    streets: ['JL. THAMRIN', 'JL. SUDIRMAN', 'JL. GAJAH MADA'],
  },
  '63': {
    city: 'MANILA',
    region: 'NCR',
    postal: '1000',
    county: 'MNL',
    streets: ['AYALA AVE', 'MAKATI AVE', 'ROXAS BLVD'],
  },
  '64': {
    city: 'AUCKLAND',
    region: 'AUK',
    postal: '1010',
    county: 'AUK',
    streets: ['QUEEN ST', 'KARANGAHAPE RD', 'PONSONBY RD'],
  },
  '65': {
    city: 'SINGAPORE',
    region: 'SG',
    postal: '018956',
    county: 'SGP',
    streets: ['ORCHARD RD', 'MARINA BLVD', 'RAFFLES PL'],
  },
  '66': {
    city: 'BANGKOK',
    region: 'BKK',
    postal: '10110',
    county: 'BKK',
    streets: ['SUKHUMVIT RD', 'SILOM RD', 'KHAO SAN RD'],
  },
  '81': {
    city: 'TOKYO',
    region: 'TYO',
    postal: '100-0001',
    county: 'TKY',
    streets: ['GINZA', 'SHIBUYA', 'CHIYODA'],
  },
  '82': {
    city: 'SEOUL',
    region: 'SEO',
    postal: '04524',
    county: 'SEO',
    streets: ['GANGNAM-DAERO', 'SEJONG-DAERO', 'JONGNO'],
  },
  '84': {
    city: 'HANOI',
    region: 'HN',
    postal: '100000',
    county: 'HAN',
    streets: ['HOAN KIEM ST', 'TRANG TIEN ST', 'BA TRIEU ST'],
  },
  '86': {
    city: 'BEIJING',
    region: 'BJ',
    postal: '100000',
    county: 'BEI',
    streets: ['CHANGAN AVE', 'WANGFUJING ST', 'QIANMEN ST'],
  },
  '90': {
    city: 'ISTANBUL',
    region: 'IST',
    postal: '34000',
    county: 'IST',
    streets: ['ISTIKLAL AVE', 'BAGDAT AVE', 'GALATA TOWER'],
  },
  '91': {
    city: 'MUMBAI',
    region: 'MH',
    postal: '400001',
    county: 'MUM',
    streets: ['MARINE DR', 'LINKING RD', 'MG RD'],
  },
  '234': {
    city: 'LAGOS',
    region: 'LA',
    postal: '100001',
    county: 'LOS',
    streets: ['BROAD ST', 'MARINA RD', 'ADMIRALTY WAY'],
  },
  '254': {
    city: 'NAIROBI',
    region: 'NBO',
    postal: '00100',
    county: 'NBI',
    streets: ['MOI AVE', 'KENYATTA AVE', 'WAIYAKI WAY'],
  },
  '351': {
    city: 'LISBON',
    region: 'LIS',
    postal: '1100',
    county: 'LIS',
    streets: ['AV. DA LIBERDADE', 'RUA AUGUSTA', 'PRACA DO COMERCIO'],
  },
  '353': {
    city: 'DUBLIN',
    region: 'DUB',
    postal: 'D02',
    county: 'DUB',
    streets: ['GRAFTON ST', 'OCONNELL ST', 'DAME ST'],
  },
  '358': {
    city: 'HELSINKI',
    region: 'U',
    postal: '00100',
    county: 'HEL',
    streets: ['MANNERHEIMINTIE', 'ALEKSANTERINKATU', 'ESPLANADI'],
  },
  '380': {
    city: 'KYIV',
    region: 'KY',
    postal: '01001',
    county: 'KYI',
    streets: ['KHRESHCHATYK', 'ANDRIIVSKYI DESCENT', 'VOLODYMYRSKA ST'],
  },
  '972': {
    city: 'TEL AVIV',
    region: 'TA',
    postal: '6100000',
    county: 'TLV',
    streets: ['ROTHSCHILD BLVD', 'DIZENGOFF ST', 'ALLENBY ST'],
  },
};

const CALLING_CODES = Object.keys(LOCALES).sort((a, b) => b.length - a.length);

/** FNV-1a: turns the seed into a 32-bit integer for the PRNG. */
function hashSeed(value: string): number {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Small deterministic PRNG (mulberry32). */
function createRng(seed: string): () => number {
  let state = hashSeed(seed);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

function pick<T>(rng: () => number, values: readonly T[]): T {
  return values[randomInt(rng, 0, values.length - 1)];
}

/**
 * Derives a UUID v5-shaped identifier from the seed. It is not registered
 * anywhere; it only needs to be unique-looking and stable per user.
 */
export function deriveUuid(seed: string): string {
  const hex = createHash('sha1').update(`orbitbot:${seed}`).digest('hex').split('');
  hex[12] = '5';
  hex[16] = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const value = hex.join('');
  return [
    value.slice(0, 8),
    value.slice(8, 12),
    value.slice(12, 16),
    value.slice(16, 20),
    value.slice(20, 32),
  ]
    .join('-')
    .toUpperCase();
}

/** Accent-free uppercase, so the canvas font always has the glyphs. */
function asciiUpper(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase();
}

/**
 * Builds a locale from the Americas catalog for the phone's country. The state
 * and street are chosen deterministically from the seed, so the same user keeps
 * the same address between renders.
 *
 * @returns The locale, or null when the country is not in the catalog or has no
 *   streets to draw.
 */
function catalogLocale(phone: string, seed: string): LicenseLocale | null {
  const country = findCountryByPhone(phone);
  if (!country) return null;

  const states = getStates(country.id).filter(state => state.streets.length > 0);
  if (states.length === 0) return null;

  const rng = createRng(`${seed}:${country.iso2}`);
  const state = pick(rng, states);
  const street = pick(rng, state.streets);
  const region = (state.code?.split('-').pop() || country.iso2).trim().toUpperCase();

  logger.info({
    context: 'LicenseData',
    message: `${country.iso2} -> ${asciiUpper(state.name)}, ${region}`,
  });

  return {
    city: asciiUpper(state.name),
    region,
    postal: String(randomInt(rng, 10000, 99999)),
    county: region.slice(0, 3),
    streets: [asciiUpper(street)],
  };
}

/**
 * Resolves the address block for a phone number.
 *
 * American numbers are resolved against `americas.json` (country by calling
 * code, then a deterministic state and street); any other number uses the
 * static table. Hawaii is the fallback when nothing matches.
 *
 * @param phone Phone in any format.
 * @param seed Stable value used to pick a state; defaults to the phone digits.
 */
export function resolveLocale(phone?: string, seed?: string): LicenseLocale {
  const digits = (phone ?? '').replace(/\D/g, '');
  const fromCatalog = catalogLocale(digits, seed ?? digits);
  if (fromCatalog) return fromCatalog;

  const code = CALLING_CODES.find(callingCode => digits.startsWith(callingCode));
  return code ? LOCALES[code] : DEFAULT_LOCALE;
}

/** Formats a date as DD/MM/YYYY, as printed on the license. */
export function formatLicenseDate(date: Date): string {
  const day = String(date.getDate()).padStart(2, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  return `${day}/${month}/${date.getFullYear()}`;
}

function addYears(date: Date, years: number): Date {
  const result = new Date(date.getTime());
  result.setFullYear(result.getFullYear() + years);
  return result;
}

/** Builds every filler field from the seed and the phone-derived locale. */
export function buildLicenseData(input: LicenseDataInput): LicenseData {
  const rng = createRng(input.seed || 'orbitbot');
  const locale = resolveLocale(input.phone, input.seed || 'orbitbot');
  const issue = new Date(input.issuedAt ?? Date.now());
  const birthYear = randomInt(rng, 1958, 1997);
  const dob = new Date(birthYear, randomInt(rng, 0, 11), randomInt(rng, 1, 28));
  const exp = addYears(issue, randomInt(rng, 4, 8));

  const heightInches = randomInt(rng, 60, 78);
  const feet = Math.floor(heightInches / 12);
  const inches = String(heightInches % 12).padStart(2, '0');
  const street = pick(rng, locale.streets);
  const houseNumber = randomInt(rng, 100, 9999);

  return {
    number: deriveUuid(input.seed),
    dob: formatLicenseDate(dob),
    exp: formatLicenseDate(exp),
    issue: formatLicenseDate(issue),
    ht: `${feet}'${inches}"`,
    wt: String(randomInt(rng, 110, 250)),
    hair: pick(rng, ['BLK', 'BRN', 'BLD', 'RED', 'GRY']),
    eyes: pick(rng, ['BRN', 'BLU', 'GRN', 'HAZ', 'GRY']),
    sex: pick(rng, ['M', 'F']),
    cty: locale.county,
    class: '3',
    restr: pick(rng, ['NONE', 'A']),
    endorse: pick(rng, ['NONE', 'M']),
    address: `${houseNumber} ${street}`,
    cityState: `${locale.city}, ${locale.region} ${locale.postal}`,
  };
}

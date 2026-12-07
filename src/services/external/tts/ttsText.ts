/**
 * ttsText.ts
 *
 * Pure text pipeline for TTS: cleanup, Spanglish detection, phonetic
 * respelling for the Spanish voice and the minimal respelling for the English
 * voice. No network or file I/O here, so every rule is unit-testable.
 *
 * @author **Carlos G**
 * @created 2026-12-07
 */

import {
  AMBIGUOUS_WORDS,
  CHAT_ABBR,
  ENGLISH_PATTERN,
  ENGLISH_WORDS,
  EN_VOICE_RESPELL,
  PHONETIC,
  SH_REPLACEMENT,
  SPANISH_SUFFIX,
  SPANISH_WORDS,
} from './ttsLexicon.js';

const WORD_RE = /[\p{L}']+/gu;

export const escapeXml = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

/** Limpia el texto para que la voz no lea basura. */
export function normalizeText(raw: string): string {
  return raw
    .replace(/[\u2018\u2019]/g, "'") // apóstrofes curvos
    .replace(/https?:\/\/\S+/gi, '') // URLs
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '') // emojis
    .replace(/\b(?:ja|je|ji|jo|ju){3,}\b/gi, 'jajaja') // jajajajaja
    .replace(/(\p{L})\1{2,}/gu, '$1$1') // holaaaaa → holaa
    .replace(WORD_RE, w => CHAT_ABBR[w.toLowerCase()] ?? w) // xq → porque
    .replace(/\s+/g, ' ')
    .trim();
}

/** Candidatos de búsqueda: "shii" → ["shii", "shi"]. */
const candidates = (key: string): string[] => [key, key.replace(/(.)\1+/g, '$1')];

type Kind = 'es' | 'en' | 'ambiguous';

function classify(word: string): Kind {
  const key = word.toLowerCase().replace(/^'+|'+$/g, '');
  if (SPANISH_WORDS.has(key) || /[áéíóúñü]/.test(key)) return 'es';
  if (AMBIGUOUS_WORDS.has(key)) return 'ambiguous';
  for (const c of candidates(key)) {
    if (PHONETIC[c] !== undefined || ENGLISH_WORDS.has(c)) return 'en';
  }
  if (key.length >= 3 && !SPANISH_SUFFIX.test(key) && ENGLISH_PATTERN.test(key)) return 'en';
  return 'es';
}

/** Fracción de palabras (sin contar ambiguas) que están en inglés. */
export function englishRatio(text: string): number {
  let en = 0;
  let total = 0;
  for (const word of text.match(WORD_RE) ?? []) {
    const kind = classify(word);
    if (kind === 'ambiguous') continue;
    total++;
    if (kind === 'en') en++;
  }
  return total === 0 ? 0 : en / total;
}

/** Reescribe el inglés como lo diría un latino, para la voz en español. */
export function toLatinSpanglish(text: string): string {
  return text.replace(WORD_RE, word => {
    const key = word.toLowerCase();
    for (const c of candidates(key)) {
      const phonetic = PHONETIC[c];
      if (phonetic === undefined) continue;
      // Conserva el alargado: "shii" → "chii".
      const tail = key.match(/([aeiouy])\1+$/);
      return tail && c !== key ? phonetic + tail[1] : phonetic;
    }
    // Fuera del léxico: solo arregla el sonido "sh" (beshiiito → bechiito).
    return /sh/i.test(word) ? word.replace(/sh/gi, SH_REPLACEMENT) : word;
  });
}

/** Ajustes mínimos para la voz inglesa. */
export function toEnglishVoiceText(text: string): string {
  return text.replace(WORD_RE, word => {
    for (const c of candidates(word.toLowerCase())) {
      const respell = EN_VOICE_RESPELL[c];
      if (respell !== undefined) return respell;
    }
    return word;
  });
}

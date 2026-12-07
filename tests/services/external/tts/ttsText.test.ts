/**
 * ttsText.test.ts
 *
 * Pure rules behind the Spanglish TTS: cleanup, language detection,
 * phonetic respelling and XML escaping. No network, no timers.
 *
 * @author **Carlos G**
 */

import { describe, expect, it } from 'vitest';
import {
  englishRatio,
  escapeXml,
  normalizeText,
  toEnglishVoiceText,
  toLatinSpanglish,
} from '../../../../src/services/external/tts/ttsText.js';

describe('normalizeText', () => {
  it('collapses whitespace and trims', () => {
    expect(normalizeText('  Hola   mundo  ')).toBe('Hola mundo');
  });

  it('removes URLs, emojis and zero-width joiners', () => {
    expect(normalizeText('mira https://example.com/a esto 😀👨‍👩‍👧')).toBe('mira esto');
  });

  it('shortens laughter and repeated letters', () => {
    expect(normalizeText('jajajajajaja')).toBe('jajaja');
    expect(normalizeText('holaaaaa')).toBe('holaa');
  });

  it('expands chat abbreviations without changing the rest', () => {
    expect(normalizeText('xq tmb bn')).toBe('porque también bien');
  });

  it('normalizes curly apostrophes and keeps Spanish punctuation', () => {
    expect(normalizeText('¿Don’t sabes?')).toBe("¿Don't sabes?");
  });

  it('returns an empty string when there is nothing readable', () => {
    expect(normalizeText('   ')).toBe('');
    expect(normalizeText('https://example.com 😀')).toBe('');
  });
});

describe('englishRatio', () => {
  it('is zero for Spanish', () => {
    expect(englishRatio('Hola, ¿cómo estás?')).toBe(0);
  });

  it('is one for English', () => {
    expect(englishRatio('Hello, how are you today?')).toBe(1);
  });

  it('counts a mixed sentence', () => {
    expect(englishRatio('Hola bro, ¿cómo estás?')).toBe(0.25);
  });

  it('ignores ambiguous words', () => {
    expect(englishRatio('me he no a in is')).toBe(0);
  });

  it('does not treat Spanish diminutives with "sh" as English', () => {
    expect(englishRatio('beshito')).toBe(0);
  });

  it('is zero for empty text', () => {
    expect(englishRatio('')).toBe(0);
  });
});

describe('toLatinSpanglish', () => {
  it('respells slang for the Spanish voice', () => {
    expect(toLatinSpanglish('bro eso estuvo shi')).toBe('bro eso estuvo chi');
    expect(toLatinSpanglish('cool')).toBe('cul');
  });

  it('keeps the elongation of a vowel', () => {
    expect(toLatinSpanglish('shii')).toBe('chii');
  });

  it('fixes "sh" outside the lexicon', () => {
    expect(toLatinSpanglish('beshiiito')).toBe('bechiiito');
  });

  it('leaves unknown words without "sh" untouched', () => {
    expect(toLatinSpanglish('hello world')).toBe('jelou world');
  });
});

describe('toEnglishVoiceText', () => {
  it('applies the minimal English respelling', () => {
    expect(toEnglishVoiceText('shi')).toBe('shee');
    expect(toEnglishVoiceText('shii')).toBe('shee');
  });

  it('leaves other words untouched', () => {
    expect(toEnglishVoiceText('hola amigo')).toBe('hola amigo');
  });
});

describe('escapeXml', () => {
  it('escapes every XML-sensitive character', () => {
    expect(escapeXml(`a & b < c > d "e" 'f'`)).toBe(
      'a &amp; b &lt; c &gt; d &quot;e&quot; &apos;f&apos;',
    );
  });
});

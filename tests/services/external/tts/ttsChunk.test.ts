/**
 * ttsChunk.test.ts
 *
 * Pins the sentence-aware split: every chunk fits the request cap, the text is
 * preserved, and punctuation is preferred over a hard cut.
 *
 * @author **Carlos G**
 */

import { describe, expect, it } from 'vitest';
import { DEFAULT_CHUNK_SIZE, splitForTts } from '../../../../src/services/external/tts/ttsChunk.js';

describe('splitForTts', () => {
  it('returns a short text as one chunk', () => {
    expect(splitForTts('Hola mundo')).toEqual(['Hola mundo']);
  });

  it('returns an empty array when there is nothing to read', () => {
    expect(splitForTts('   ')).toEqual([]);
  });

  it('splits at sentence boundaries', () => {
    const text = 'Uno. Dos. Tres. Cuatro.';
    expect(splitForTts(text, 10)).toEqual(['Uno. Dos.', 'Tres.', 'Cuatro.']);
  });

  it('falls back to a clause boundary', () => {
    expect(splitForTts('uno, dos, tres', 9)).toEqual(['uno, dos,', 'tres']);
  });

  it('falls back to whitespace', () => {
    expect(splitForTts('uno dos tres cuatro', 9)).toEqual(['uno dos', 'tres', 'cuatro']);
  });

  it('cuts a word that is longer than the cap', () => {
    expect(splitForTts('x'.repeat(25), 10)).toEqual([
      'x'.repeat(10),
      'x'.repeat(10),
      'x'.repeat(5),
    ]);
  });

  it('never exceeds the cap and preserves the words', () => {
    const text = 'Orbit convierte texto en voz. '.repeat(20).trim();
    const chunks = splitForTts(text, DEFAULT_CHUNK_SIZE);

    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(DEFAULT_CHUNK_SIZE);
    expect(chunks.join(' ')).toBe(text);
  });
});

/**
 * mediaFilename.test.ts
 *
 * Untrusted download titles must never produce a path or an empty name.
 */

import { describe, it, expect } from 'vitest';
import { safeMediaFileName } from '../../src/utils/mediaFilename.js';

describe('safeMediaFileName', () => {
  it('keeps letters, digits, spaces and hyphens as an underscored name', () => {
    expect(safeMediaFileName('Bad Bunny - Tití Me Preguntó', 'mp3')).toBe(
      'Bad_Bunny_-_Tit_Me_Pregunt.mp3',
    );
  });

  it('strips path separators and other unsafe characters', () => {
    expect(safeMediaFileName('../../etc/passwd', 'mp3')).toBe('etcpasswd.mp3');
    expect(safeMediaFileName('a<>:"/\\|?*b', 'mp3')).toBe('ab.mp3');
  });

  it('falls back to a stable name when the title is empty or only symbols', () => {
    expect(safeMediaFileName('', 'mp3')).toBe('audio.mp3');
    expect(safeMediaFileName('🔥🔥', 'mp3')).toBe('audio.mp3');
  });

  it('caps the base at 60 characters', () => {
    const name = safeMediaFileName('a'.repeat(80), 'mp3');
    expect(name).toBe(`${'a'.repeat(60)}.mp3`);
  });
});

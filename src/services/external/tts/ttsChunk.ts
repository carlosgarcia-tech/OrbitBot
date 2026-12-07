/**
 * ttsChunk.ts
 *
 * Sentence-aware chunking for the TypeScript TTS engine. Edge accepts a large
 * SSML request but `msedge-tts` starts dropping `turn.end` around 1.500
 * characters, so the text is split into chunks that are safe to synthesize
 * independently and then concatenated as MP3 frames.
 *
 * @author **Carlos G**
 * @created 2026-12-07
 */

/** Characters per request; well below the observed Edge cutoff. */
export const DEFAULT_CHUNK_SIZE = 450;

/** Boundaries tried in order: sentence, clause, then any whitespace. */
const BOUNDARIES: readonly RegExp[] = [/[.!?…]+["'»”’)\]]*(?=\s|$)/g, /[,;:](?=\s|$)/g, /\s+/g];

/**
 * Splits text into chunks of at most `maxChars`, preferring sentence ends.
 *
 * The result preserves every non-whitespace character: joining the chunks
 * with a single space reproduces the normalized input. A word longer than the
 * cap is cut hard instead of growing the chunk.
 *
 * @param text Normalized text to split.
 * @param maxChars Maximum characters per chunk.
 * @returns One or more non-empty chunks; empty input yields an empty array.
 */
export function splitForTts(text: string, maxChars: number = DEFAULT_CHUNK_SIZE): string[] {
  const limit = Math.max(1, Math.floor(maxChars));
  const chunks: string[] = [];
  let rest = text.trim();

  while (rest.length > limit) {
    const window = rest.slice(0, limit + 1);
    let cut = 0;

    for (const boundary of BOUNDARIES) {
      for (const match of window.matchAll(boundary)) {
        const start = match.index ?? 0;
        const end = start + match[0].length;
        if (end <= limit) cut = Math.max(cut, end);
        else if (start > 0 && start <= limit) cut = Math.max(cut, start);
      }
      if (cut > 0) break;
    }

    // No punctuation or space in range: cut the long word at the cap.
    if (cut === 0) cut = limit;

    const chunk = rest.slice(0, cut).trim();
    if (chunk) chunks.push(chunk);
    rest = rest.slice(cut).trim();
  }

  if (rest) chunks.push(rest);
  return chunks;
}

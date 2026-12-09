/**
 * mediaFilename.ts
 *
 * Builds the file name WhatsApp shows next to a downloaded audio or video.
 *
 * Download titles come from third-party metadata, so they are treated as
 * untrusted text: everything that is not a word character, space or hyphen is
 * dropped, spaces become underscores and the base is capped at 60 characters.
 *
 * @author **Carlos G**
 * @github carlosgarcia-tech
 * @tiktok carlos.grcia0
 * @instagram carlos.gxv
 * @created 2026-03-16
 */

/** Fallback when a title is empty or made only of stripped characters. */
const FALLBACK_BASE = 'audio';

/** Maximum base length before the extension, matching the downloader limit. */
const MAX_BASE_LENGTH = 60;

/**
 * Sanitizes a media title into a safe download file name.
 *
 * @param title Untrusted title from the platform metadata.
 * @param extension File extension without the dot (e.g. `mp3`).
 * @returns `<base>.<extension>`, never empty and without path separators.
 */
export function safeMediaFileName(title: string, extension: string): string {
  const base =
    title
      .replace(/[^\w\s-]/g, '')
      .trim()
      .replace(/\s+/g, '_')
      .slice(0, MAX_BASE_LENGTH) || FALLBACK_BASE;
  return `${base}.${extension}`;
}

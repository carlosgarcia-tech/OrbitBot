/**
 * InstagramImageParser.ts
 *
 * Pure helpers that recover still images from an Instagram post when yt-dlp
 * cannot find video formats (image-only posts and carousels).
 *
 * Strategy: the public embed page always renders one slide as
 * `<img class="EmbeddedMediaImage">`. yt-dlp's error output names every
 * carousel child shortcode, so each child's embed page can be fetched to get
 * the remaining slides without an authenticated session.
 *
 * @author **Carlos G**
 * @created 2026-12-07
 */

/** Public post URLs only; reels and stories are video or login-gated. */
const POST_URL_PATTERN = /instagram\.com\/(?:p|tv)\/([A-Za-z0-9_-]+)/i;

/** yt-dlp reports one line per carousel child that has no video formats. */
const NO_VIDEO_FORMATS_PATTERN = /\[Instagram\]\s+([A-Za-z0-9_-]+):\s*No video formats found/gi;

/** The embed page marks the rendered slide with this class. */
const EMBED_IMAGE_CLASS = 'EmbeddedMediaImage';

const OG_IMAGE_PATTERN = /<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i;

/**
 * Extracts the post shortcode from a public Instagram URL.
 *
 * @param url Post URL, with or without query string.
 * @returns The shortcode, or null for reels, stories and foreign URLs.
 */
export function instagramPostShortcode(url: string): string | null {
  return POST_URL_PATTERN.exec(url)?.[1] ?? null;
}

/**
 * Extracts every carousel child shortcode named in a yt-dlp error.
 *
 * yt-dlp aborts an image slide with "No video formats found" but keeps walking
 * the carousel, so its stderr is a reliable list of the slides to fetch.
 *
 * @param stderr yt-dlp error output.
 * @returns Unique shortcodes in the order yt-dlp reported them.
 */
export function instagramCarouselShortcodes(stderr: string): string[] {
  const codes = new Set<string>();
  for (const match of stderr.matchAll(NO_VIDEO_FORMATS_PATTERN)) {
    const code = match[1];
    if (code) codes.add(code);
  }
  return [...codes];
}

/**
 * Reads the slide image URL from an Instagram embed page.
 *
 * @param html Embed page HTML.
 * @returns The decoded image URL, or null when the page has no image.
 */
export function parseInstagramEmbedImage(html: string): string | null {
  for (const tag of html.matchAll(/<img\b[^>]*>/gi)) {
    if (!tag[0].includes(EMBED_IMAGE_CLASS)) continue;
    const src = /\bsrc="([^"]+)"/i.exec(tag[0])?.[1];
    if (src) return decodeHtmlEntities(src);
  }

  const ogImage = OG_IMAGE_PATTERN.exec(html)?.[1];
  return ogImage ? decodeHtmlEntities(ogImage) : null;
}

/** Instagram escapes `&` in image URLs as `&amp;` inside the embed HTML. */
function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

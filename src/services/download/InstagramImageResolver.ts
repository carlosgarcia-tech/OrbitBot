/**
 * InstagramImageResolver.ts
 *
 * Resolves the still-image slides of a public Instagram post through the
 * public embed pages, without cookies or login. Used only when yt-dlp reports
 * that the post has no video formats (the image-post failure).
 *
 * @author **Carlos G**
 * @created 2026-12-07
 */

import axios from 'axios';
import { logger } from '@/utils/logger.js';
import { MAX_IMAGE_POST_ITEMS } from './DownloadService.js';
import {
  instagramCarouselShortcodes,
  instagramPostShortcode,
  parseInstagramEmbedImage,
} from './InstagramImageParser.js';

const EMBED_BASE_URL = 'https://www.instagram.com/p';
const EMBED_TIMEOUT_MS = 15000;
const BROWSER_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';

/** Instagram serves media from these CDNs; anything else is not downloaded. */
const ALLOWED_IMAGE_HOSTS = ['cdninstagram.com', 'fbcdn.net'];

/** Fetches one embed page as text. Injectable so tests stay offline. */
export type InstagramHtmlFetcher = (url: string) => Promise<string>;

/** Fetches a page with the headers Instagram expects for public embeds. */
async function fetchEmbedHtml(url: string): Promise<string> {
  const response = await axios.get<string>(url, {
    responseType: 'text',
    timeout: EMBED_TIMEOUT_MS,
    headers: {
      'User-Agent': BROWSER_USER_AGENT,
      'Accept-Language': 'en-US,en;q=0.9',
    },
  });
  return response.data;
}

/**
 * Rejects embed payloads that point outside Instagram's media CDNs. The embed
 * page is remote input, so the bot must not fetch an arbitrary host from it.
 */
function isInstagramCdnImage(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      ALLOWED_IMAGE_HOSTS.some(host => url.hostname === host || url.hostname.endsWith(`.${host}`))
    );
  } catch {
    return false;
  }
}

/** Resolves carousel slide image URLs from embed pages. */
export class InstagramImageResolver {
  constructor(private readonly fetchHtml: InstagramHtmlFetcher = fetchEmbedHtml) {}

  /**
   * Resolves the image URLs of one post.
   *
   * @param url Public post URL supplied by the user.
   * @param ytDlpError Error output from the failed yt-dlp probe; it names the
   *   carousel children that must be fetched individually.
   * @returns Unique image URLs, in slide order, capped by `MAX_IMAGE_POST_ITEMS`.
   */
  async resolve(url: string, ytDlpError = ''): Promise<string[]> {
    const shortcodes = this.shortcodesFor(url, ytDlpError);
    const images: string[] = [];

    for (const shortcode of shortcodes) {
      if (images.length >= MAX_IMAGE_POST_ITEMS) break;
      await this.appendSlide(shortcode, images);
    }

    return images;
  }

  /** Parent first, then every carousel child reported by yt-dlp. */
  private shortcodesFor(url: string, ytDlpError: string): string[] {
    const codes = [instagramPostShortcode(url), ...instagramCarouselShortcodes(ytDlpError)];
    const unique = new Set(codes.filter((code): code is string => Boolean(code)));
    return [...unique].slice(0, MAX_IMAGE_POST_ITEMS);
  }

  /** Fetches one slide; a broken slide must not hide the remaining ones. */
  private async appendSlide(shortcode: string, images: string[]): Promise<void> {
    try {
      const html = await this.fetchHtml(`${EMBED_BASE_URL}/${shortcode}/embed/captioned/`);
      const image = parseInstagramEmbedImage(html);
      if (image && isInstagramCdnImage(image) && !images.includes(image)) images.push(image);
    } catch (error) {
      logger.debug(
        `[Instagram] no se pudo resolver la imagen ${shortcode}: ${(error as Error).message}`,
      );
    }
  }
}

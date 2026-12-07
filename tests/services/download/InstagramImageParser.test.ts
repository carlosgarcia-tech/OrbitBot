/**
 * InstagramImageParser.test.ts
 *
 * Pure parsing rules behind the image-post fallback: which URLs are posts,
 * how yt-dlp names carousel children, and how the embed page exposes a slide.
 *
 * @author **Carlos G**
 */

import { describe, expect, it } from 'vitest';
import {
  instagramCarouselShortcodes,
  instagramPostShortcode,
  parseInstagramEmbedImage,
} from '../../../src/services/download/InstagramImageParser.js';

const IMAGE_URL = 'https://scontent.cdninstagram.com/one.jpg?_nc_cat=1&amp;oe=ABC';

describe('instagramPostShortcode', () => {
  it('extracts the shortcode from post URLs with query strings', () => {
    expect(instagramPostShortcode('https://www.instagram.com/p/DgXrxWotG_a/?igsh=abc')).toBe(
      'DgXrxWotG_a',
    );
    expect(instagramPostShortcode('https://instagram.com/tv/ABC_123/')).toBe('ABC_123');
  });

  it('ignores reels, stories and foreign URLs', () => {
    expect(instagramPostShortcode('https://www.instagram.com/reel/ABC123/')).toBeNull();
    expect(instagramPostShortcode('https://www.instagram.com/stories/user/123')).toBeNull();
    expect(instagramPostShortcode('https://example.com/p/ABC123/')).toBeNull();
  });
});

describe('instagramCarouselShortcodes', () => {
  it('collects every child shortcode and removes duplicates', () => {
    const stderr = [
      'ERROR: [Instagram] DgXrxWotG_a: No video formats found!; please report',
      'ERROR: [Instagram] DgXrxXMtojq: No video formats found!; please report',
      'ERROR: [Instagram] DgXrxWotG_a: No video formats found!; please report',
      'ERROR: [Instagram] DgXrxYTtW2n: No video formats found!',
      'ERROR: [Instagram] other: Login required',
    ].join('\n');

    expect(instagramCarouselShortcodes(stderr)).toEqual([
      'DgXrxWotG_a',
      'DgXrxXMtojq',
      'DgXrxYTtW2n',
    ]);
  });

  it('returns no codes when yt-dlp failed for another reason', () => {
    expect(instagramCarouselShortcodes('ERROR: [Instagram] ABC: Login required')).toEqual([]);
  });
});

describe('parseInstagramEmbedImage', () => {
  it('reads the embed slide and decodes HTML entities', () => {
    const html = `<html><img alt="post" class="EmbeddedMediaImage" src="${IMAGE_URL}"></html>`;
    expect(parseInstagramEmbedImage(html)).toBe(
      'https://scontent.cdninstagram.com/one.jpg?_nc_cat=1&oe=ABC',
    );
  });

  it('finds the class even when src comes first', () => {
    const html = `<img src="${IMAGE_URL}" class="x EmbeddedMediaImage y" alt="post">`;
    expect(parseInstagramEmbedImage(html)).toContain('one.jpg');
  });

  it('falls back to og:image and returns null when there is no image', () => {
    expect(
      parseInstagramEmbedImage('<meta property="og:image" content="https://cdn.test/og.jpg">'),
    ).toBe('https://cdn.test/og.jpg');
    expect(parseInstagramEmbedImage('<html><body>Login</body></html>')).toBeNull();
  });
});

/**
 * InstagramImageResolver.test.ts
 *
 * The resolver walks the embed page of the post and of every carousel child
 * named by yt-dlp, without any authenticated session.
 *
 * @author **Carlos G**
 */

import { describe, expect, it, vi } from 'vitest';
import { InstagramImageResolver } from '../../../src/services/download/InstagramImageResolver.js';
import { MAX_IMAGE_POST_ITEMS } from '../../../src/services/download/DownloadService.js';

/** Embed page whose only relevant node is the rendered slide. */
function embedPage(shortcode: string): string {
  return `<html><img class="EmbeddedMediaImage" src="https://scontent.cdninstagram.com/${shortcode}.jpg?a=1&amp;b=2"></html>`;
}

describe('InstagramImageResolver', () => {
  it('resolves the parent post and every carousel child in order', async () => {
    const fetchHtml = vi.fn(async (url: string) => {
      const shortcode = url.split('/p/')[1]?.split('/')[0] ?? 'unknown';
      return embedPage(shortcode);
    });
    const resolver = new InstagramImageResolver(fetchHtml);

    const images = await resolver.resolve(
      'https://www.instagram.com/p/PARENT/',
      'ERROR: [Instagram] PARENT: No video formats found!\nERROR: [Instagram] CHILD1: No video formats found!',
    );

    expect(images).toEqual([
      'https://scontent.cdninstagram.com/PARENT.jpg?a=1&b=2',
      'https://scontent.cdninstagram.com/CHILD1.jpg?a=1&b=2',
    ]);
    expect(fetchHtml).toHaveBeenCalledWith('https://www.instagram.com/p/CHILD1/embed/captioned/');
  });

  it('skips duplicated slides and keeps going after a broken child', async () => {
    const fetchHtml = vi.fn(async (url: string) => {
      if (url.includes('BROKEN')) throw new Error('HTTP 404');
      return embedPage('SAME');
    });

    const images = await new InstagramImageResolver(fetchHtml).resolve(
      'https://www.instagram.com/p/PARENT/',
      'ERROR: [Instagram] BROKEN: No video formats found!\nERROR: [Instagram] CHILD: No video formats found!',
    );

    expect(images).toEqual(['https://scontent.cdninstagram.com/SAME.jpg?a=1&b=2']);
  });

  it('rejects image URLs outside the Instagram CDNs', async () => {
    const fetchHtml = vi.fn(
      async () => '<img class="EmbeddedMediaImage" src="https://attacker.test/steal.jpg">',
    );

    const images = await new InstagramImageResolver(fetchHtml).resolve(
      'https://www.instagram.com/p/PARENT/',
    );

    expect(images).toEqual([]);
  });

  it('caps the number of embed pages it fetches', async () => {
    const fetchHtml = vi.fn(async (url: string) => {
      const shortcode = url.split('/p/')[1]?.split('/')[0] ?? 'unknown';
      return embedPage(shortcode);
    });
    const codes = Array.from({ length: MAX_IMAGE_POST_ITEMS + 5 }, (_, index) => `C${index}`);
    const stderr = codes
      .map(code => `ERROR: [Instagram] ${code}: No video formats found!`)
      .join('\n');

    const images = await new InstagramImageResolver(fetchHtml).resolve(
      'https://www.instagram.com/p/PARENT/',
      stderr,
    );

    expect(images).toHaveLength(MAX_IMAGE_POST_ITEMS);
    expect(fetchHtml).toHaveBeenCalledTimes(MAX_IMAGE_POST_ITEMS);
  });

  it('returns no images for a URL it cannot map to a post', async () => {
    const fetchHtml = vi.fn(async () => embedPage('X'));
    const images = await new InstagramImageResolver(fetchHtml).resolve(
      'https://www.instagram.com/reel/ABC/',
    );
    expect(images).toEqual([]);
    expect(fetchHtml).not.toHaveBeenCalled();
  });
});

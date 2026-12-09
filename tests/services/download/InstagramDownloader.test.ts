/**
 * InstagramDownloader.test.ts
 *
 * Covers the failure that motivated the feature: yt-dlp cannot encode an
 * image-only Instagram post, so the downloader resolves the slides through the
 * embed pages and downloads them to temp files.
 *
 * @author **Carlos G**
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { extractLeft, extractRight, isLeft, isRight } from '../../../src/utils/either.js';
import { InstagramDownloader } from '../../../src/services/download/InstagramDownloader.js';
import { InstagramImageResolver } from '../../../src/services/download/InstagramImageResolver.js';
import {
  MAX_IMAGE_POST_BYTES,
  MAX_IMAGE_POST_ITEMS,
} from '../../../src/services/download/DownloadService.js';

const POST_URL = 'https://www.instagram.com/p/PARENT/';

/** Exposes the protected runner without touching yt-dlp or the real temp dir. */
class TestInstagramDownloader extends InstagramDownloader {
  public response: string | Error = '';
  public commands: string[][] = [];

  constructor(
    private readonly tmpDir: string,
    resolver?: InstagramImageResolver,
    fetchImage?: (url: string) => Promise<Buffer>,
  ) {
    super(resolver, fetchImage);
  }

  protected getTempDir(): string {
    return this.tmpDir;
  }

  protected runCommand(cmd: string, args: string[]): Promise<string> {
    void cmd;
    this.commands.push(args);
    return this.response instanceof Error
      ? Promise.reject(this.response)
      : Promise.resolve(this.response);
  }
}

/** Fake embed page for the given shortcode. */
function embedResolver(shortcodes: string[], seen: string[] = []): InstagramImageResolver {
  return new InstagramImageResolver(async url => {
    const shortcode = url.split('/p/')[1]?.split('/')[0] ?? 'unknown';
    seen.push(shortcode);
    return shortcodes.includes(shortcode)
      ? `<img class="EmbeddedMediaImage" src="https://scontent.cdninstagram.com/${shortcode}.jpg">`
      : '<html>no image</html>';
  });
}

describe('InstagramDownloader media info', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'instagram-downloader-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('keeps the yt-dlp path for video posts', async () => {
    const downloader = new TestInstagramDownloader(tmpDir);
    downloader.response = JSON.stringify({
      ext: 'mp4',
      title: 'Reel',
      uploader: 'someone',
      thumbnail: 'https://scontent.cdninstagram.com/thumb.jpg',
    });

    const result = await downloader.getMediaInfo('https://www.instagram.com/reel/ABC/');

    expect(isRight(result)).toBe(true);
    expect(extractRight(result)).toMatchObject({
      type: 'video',
      title: 'Reel',
      author: 'someone',
      thumbnailUrl: 'https://scontent.cdninstagram.com/thumb.jpg',
    });
    expect(downloader.commands[0]).toContain('--dump-json');
  });

  it('resolves every slide when yt-dlp reports no video formats', async () => {
    const downloader = new TestInstagramDownloader(
      tmpDir,
      embedResolver(['PARENT', 'CHILD1', 'CHILD2']),
    );
    downloader.response = new Error(
      [
        'ERROR: [Instagram] PARENT: No video formats found!',
        'ERROR: [Instagram] CHILD1: No video formats found!',
        'ERROR: [Instagram] CHILD2: No video formats found!',
      ].join('\n'),
    );

    const result = await downloader.getMediaInfo(POST_URL);

    expect(isRight(result)).toBe(true);
    expect(extractRight(result)).toMatchObject({
      type: 'image',
      title: 'Instagram post',
      thumbnailUrl: 'https://scontent.cdninstagram.com/PARENT.jpg',
      imageUrls: [
        'https://scontent.cdninstagram.com/PARENT.jpg',
        'https://scontent.cdninstagram.com/CHILD1.jpg',
        'https://scontent.cdninstagram.com/CHILD2.jpg',
      ],
    });
  });

  it('does not treat an unrelated yt-dlp error as an image post', async () => {
    const seen: string[] = [];
    const downloader = new TestInstagramDownloader(tmpDir, embedResolver(['PARENT'], seen));
    downloader.response = new Error('ERROR: [Instagram] PARENT: Login required');

    const result = await downloader.getMediaInfo(POST_URL);

    expect(isLeft(result)).toBe(true);
    expect(extractLeft(result).message).toBe('Error al obtener info de Instagram');
    expect(seen).toEqual([]);
  });

  it('returns a left result when the embed pages expose no image', async () => {
    const downloader = new TestInstagramDownloader(tmpDir, embedResolver([]));
    downloader.response = new Error('ERROR: [Instagram] PARENT: No video formats found!');

    const result = await downloader.getMediaInfo(POST_URL);

    expect(isLeft(result)).toBe(true);
  });
});

describe('InstagramDownloader.downloadImages', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'instagram-images-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('writes every slide with the extension from its URL', async () => {
    const fetchImage = vi.fn(async (url: string) => Buffer.from(`bytes:${url}`));
    const downloader = new TestInstagramDownloader(tmpDir, undefined, fetchImage);

    const result = await downloader.downloadImages([
      'https://scontent.cdninstagram.com/one.jpg?a=1',
      'https://scontent.cdninstagram.com/two.png',
    ]);

    expect(isRight(result)).toBe(true);
    expect(extractRight(result)).toHaveLength(2);
    expect(extractRight(result).map(file => path.extname(file.filePath))).toEqual(['.jpg', '.png']);
    expect(fs.readFileSync(extractRight(result)[0]!.filePath, 'utf8')).toBe(
      'bytes:https://scontent.cdninstagram.com/one.jpg?a=1',
    );
    expect(extractRight(result).every(file => file.source === 'instagram embed')).toBe(true);
  });

  it('caps the number of downloaded slides', async () => {
    const fetchImage = vi.fn(async () => Buffer.from('image'));
    const downloader = new TestInstagramDownloader(tmpDir, undefined, fetchImage);
    const urls = Array.from(
      { length: MAX_IMAGE_POST_ITEMS + 4 },
      (_, index) => `https://scontent.cdninstagram.com/${index}.jpg`,
    );

    const result = await downloader.downloadImages(urls);

    expect(isRight(result)).toBe(true);
    expect(extractRight(result)).toHaveLength(MAX_IMAGE_POST_ITEMS);
    expect(fetchImage).toHaveBeenCalledTimes(MAX_IMAGE_POST_ITEMS);
  });

  it('rejects an empty carousel', async () => {
    const downloader = new TestInstagramDownloader(tmpDir);
    const result = await downloader.downloadImages([]);
    expect(isLeft(result)).toBe(true);
  });

  it('removes already-downloaded slides when a later one fails', async () => {
    const fetchImage = vi
      .fn<(url: string) => Promise<Buffer>>()
      .mockResolvedValueOnce(Buffer.from('first'))
      .mockRejectedValueOnce(new Error('CDN down'));
    const downloader = new TestInstagramDownloader(tmpDir, undefined, fetchImage);

    const result = await downloader.downloadImages([
      'https://scontent.cdninstagram.com/one.jpg',
      'https://scontent.cdninstagram.com/two.jpg',
    ]);

    expect(isLeft(result)).toBe(true);
    expect(fs.readdirSync(tmpDir)).toEqual([]);
  });

  it('rejects an image over the size budget without writing it', async () => {
    const fetchImage = vi.fn(async () => Buffer.alloc(MAX_IMAGE_POST_BYTES + 1));
    const downloader = new TestInstagramDownloader(tmpDir, undefined, fetchImage);

    const result = await downloader.downloadImages(['https://scontent.cdninstagram.com/huge.jpg']);

    expect(isLeft(result)).toBe(true);
    expect(extractLeft(result).message).toMatch(/demasiado grande/i);
    expect(fs.readdirSync(tmpDir)).toEqual([]);
  });
});

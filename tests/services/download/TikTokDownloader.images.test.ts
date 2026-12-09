/**
 * TikTokDownloader.images.test.ts
 *
 * TikTok photo slideshows arrive as `data.images` from tikwm; the downloader
 * must report them as photos and save every slide instead of looking for a
 * video format that does not exist.
 *
 * @author **Carlos G**
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { extractRight, isLeft, isRight } from '../../../src/utils/either.js';
import { TikTokApi } from '../../../src/services/download/TikTokApi.js';
import { TikTokDownloader } from '../../../src/services/download/TikTokDownloader.js';
import { TikTokGuardService } from '../../../src/services/download/TikTokGuard.js';
import { MAX_IMAGE_POST_ITEMS } from '../../../src/services/download/DownloadService.js';

const PHOTO_URL = 'https://www.tiktok.com/@user/photo/7696749231666760967';

/** tikwm stand-in that records what was downloaded. */
function photoApi(images: string[] | null, failAt?: number): TikTokApi {
  const downloads: string[] = [];
  const api = {
    downloads,
    info: async () => ({
      title: 'Photo post',
      cover: '/cover.jpg',
      images,
      author: { unique_id: 'tester' },
    }),
    absolute: (url?: string) => {
      if (!url) return undefined;
      return /^https?:\/\//i.test(url) ? url : `https://www.tikwm.com${url}`;
    },
    downloadToFile: async (url: string, filePath: string) => {
      downloads.push(url);
      if (failAt !== undefined && downloads.length === failAt) throw new Error('CDN down');
      fs.writeFileSync(filePath, `img:${url}`);
    },
  };
  return api as unknown as TikTokApi;
}

class TestTikTokImageDownloader extends TikTokDownloader {
  constructor(
    private readonly tmpDir: string,
    guard: TikTokGuardService,
    api: TikTokApi,
  ) {
    super(guard, api);
  }

  protected getTempDir(): string {
    return this.tmpDir;
  }
}

describe('TikTok photo slideshows', () => {
  let tmpDir: string;
  let guard: TikTokGuardService;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiktok-images-'));
    guard = new TikTokGuardService({
      runYtDlp: async () => '',
      cacheDir: path.join(tmpDir, 'cache'),
      cookiesPath: path.join(tmpDir, 'cookies.txt'),
      breakerPath: path.join(tmpDir, 'breaker.json'),
      minGapMs: 10,
      jitterMs: 0,
      sleep: async () => undefined,
    });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('reports a tikwm photo post as a photo with its slide count', async () => {
    const api = photoApi(['/img/one.jpg', '/img/two.jpg']);
    const downloader = new TestTikTokImageDownloader(tmpDir, guard, api);

    const info = await downloader.getVideoInfo(PHOTO_URL);

    expect(isRight(info)).toBe(true);
    expect(extractRight(info)).toMatchObject({
      type: 'photo',
      imageCount: 2,
      title: 'Photo post',
      author: 'tester',
      thumbnailUrl: 'https://www.tikwm.com/cover.jpg',
    });
  });

  it('keeps video posts unchanged', async () => {
    const api = photoApi(null);
    const downloader = new TestTikTokImageDownloader(tmpDir, guard, api);
    const info = await downloader.getVideoInfo(PHOTO_URL);
    expect(isRight(info)).toBe(true);
    expect(extractRight(info)).toMatchObject({ type: 'video', imageCount: undefined });
  });

  it('downloads every unique slide in order', async () => {
    const api = photoApi(['/img/one.jpg', 'https://cdn.test/two.webp', '/img/one.jpg']);
    const downloader = new TestTikTokImageDownloader(tmpDir, guard, api);

    const result = await downloader.downloadImages(PHOTO_URL);

    expect(isRight(result)).toBe(true);
    expect(extractRight(result)).toHaveLength(2);
    expect(extractRight(result).map(file => path.extname(file.filePath))).toEqual([
      '.jpg',
      '.webp',
    ]);
    expect(extractRight(result).every(file => file.source === 'tikwm')).toBe(true);
    expect((api as unknown as { downloads: string[] }).downloads).toEqual([
      'https://www.tikwm.com/img/one.jpg',
      'https://cdn.test/two.webp',
    ]);
  });

  it('caps the slides it downloads', async () => {
    const images = Array.from(
      { length: MAX_IMAGE_POST_ITEMS + 5 },
      (_, index) => `/img/${index}.jpg`,
    );
    const api = photoApi(images);
    const downloader = new TestTikTokImageDownloader(tmpDir, guard, api);

    const result = await downloader.downloadImages(PHOTO_URL);

    expect(isRight(result)).toBe(true);
    expect(extractRight(result)).toHaveLength(MAX_IMAGE_POST_ITEMS);
  });

  it('rejects posts without images', async () => {
    const api = photoApi([]);
    const downloader = new TestTikTokImageDownloader(tmpDir, guard, api);
    const result = await downloader.downloadImages(PHOTO_URL);
    expect(isLeft(result)).toBe(true);
  });

  it('removes partial slides when a download fails', async () => {
    const api = photoApi(['/img/one.jpg', '/img/two.jpg'], 2);
    const downloader = new TestTikTokImageDownloader(tmpDir, guard, api);

    const result = await downloader.downloadImages(PHOTO_URL);

    expect(isLeft(result)).toBe(true);
    expect(fs.readdirSync(tmpDir).filter(name => name.startsWith('tiktok_img'))).toEqual([]);
  });
});

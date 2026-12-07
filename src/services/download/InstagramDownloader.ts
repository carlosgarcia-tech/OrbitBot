/**
 * InstagramDownloader.ts
 *
 * OrbitBot services module exposing `InstagramDownloader`, `InstagramMedia`.
 *
 * Videos go through yt-dlp. Image-only posts and carousels make yt-dlp fail
 * with "No video formats found", so those fall back to the public embed pages
 * through `InstagramImageResolver`.
 *
 * @author **Carlos G**
 */

import fs from 'fs';
import axios from 'axios';
import type { Either } from '@/utils/either.js';
import { left, right } from '@/utils/either.js';
import {
  DownloadService,
  imageExtensionFromUrl,
  MAX_IMAGE_POST_BYTES,
  MAX_IMAGE_POST_ITEMS,
  type DownloadResult,
  type DownloadSuccess,
} from './DownloadService.js';
import { logError, logger } from '@/utils/logger.js';
import { NetworkError, ValidationError } from '@/utils/errors.js';
import { InstagramImageResolver } from './InstagramImageResolver.js';

export interface InstagramMedia {
  title: string;
  author: string;
  url: string;
  type: 'video' | 'image' | 'unknown';
  thumbnailUrl?: string;
  /** Still-image slides resolved from the public embed pages. */
  imageUrls?: string[];
}

/** Fetches one still image as bytes. Injectable so tests stay offline. */
export type InstagramImageFetcher = (url: string) => Promise<Buffer>;

const BROWSER_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';
const NO_VIDEO_FORMATS_PATTERN = /No video formats found/i;

/** yt-dlp video extensions; anything else recognised as an image is a photo. */
const VIDEO_EXTENSIONS = new Set(['mp4', 'mov', 'webm']);
const IMAGE_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp', 'gif']);

/** Downloads an Instagram CDN image with a referer the CDN accepts. */
async function fetchInstagramImage(url: string): Promise<Buffer> {
  const response = await axios.get<ArrayBuffer>(url, {
    responseType: 'arraybuffer',
    timeout: 30000,
    maxContentLength: MAX_IMAGE_POST_BYTES,
    headers: {
      'User-Agent': BROWSER_USER_AGENT,
      Referer: 'https://www.instagram.com/',
    },
  });
  return Buffer.from(response.data);
}

export class InstagramDownloader extends DownloadService {
  private readonly resolver: InstagramImageResolver;
  private readonly fetchImage: InstagramImageFetcher;

  constructor(
    resolver: InstagramImageResolver = new InstagramImageResolver(),
    fetchImage: InstagramImageFetcher = fetchInstagramImage,
  ) {
    super();
    this.resolver = resolver;
    this.fetchImage = fetchImage;
  }

  protected getDownloadPrefix(): string {
    return 'Instagram';
  }

  protected resolveOutputPath(expectedPath: string): string | null {
    if (fs.existsSync(expectedPath)) return expectedPath;

    const dir = expectedPath.substring(0, expectedPath.lastIndexOf('/'));
    const base = expectedPath.substring(expectedPath.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');

    try {
      const files = fs.readdirSync(dir);
      const match = files.find(f => f.startsWith(base));
      if (match) return `${dir}/${match}`;
    } catch (error) {
      logError('[InstagramDownloader] Could not list download dir for output resolution', error);
    }

    return null;
  }

  isValidUrl(url: string): boolean {
    return /instagram\.com\/(p|reel|reels|tv|stories)\//i.test(url);
  }

  /**
   * Reads post metadata. Image-only posts make yt-dlp fail, so that specific
   * error is retried through the embed-page resolver.
   *
   * @param url Public Instagram URL.
   * @returns Media metadata, with `imageUrls` filled for photo posts.
   */
  async getMediaInfo(url: string): Promise<Either<NetworkError, InstagramMedia>> {
    try {
      const output = await this.runCommand(
        'yt-dlp',
        ['--dump-json', '--no-download', '--no-playlist', '--quiet', url],
        30000,
      );
      return right(this.parseMediaInfo(JSON.parse(output.trim().split('\n')[0]), url));
    } catch (error) {
      return await this.imageInfoFromFailure(url, error);
    }
  }

  /** Fallback for the "No video formats found" error: resolve still slides. */
  private async imageInfoFromFailure(
    url: string,
    error: unknown,
  ): Promise<Either<NetworkError, InstagramMedia>> {
    const message = error instanceof Error ? error.message : String(error);

    if (NO_VIDEO_FORMATS_PATTERN.test(message)) {
      const imageUrls = await this.resolver.resolve(url, message);
      if (imageUrls.length > 0) {
        return right({
          title: 'Instagram post',
          author: 'unknown',
          url,
          type: 'image',
          thumbnailUrl: imageUrls[0],
          imageUrls,
        });
      }
    }

    logError('Instagram getMediaInfo', error);
    return left(new NetworkError('Error al obtener info de Instagram', { originalError: message }));
  }

  /** Maps a yt-dlp JSON object to the public media shape. */
  private parseMediaInfo(
    info: {
      ext?: string;
      title?: string;
      uploader?: string;
      channel?: string;
      thumbnail?: string;
    },
    url: string,
  ): InstagramMedia {
    const extension = (info.ext ?? '').toLowerCase();
    const type: InstagramMedia['type'] = VIDEO_EXTENSIONS.has(extension)
      ? 'video'
      : IMAGE_EXTENSIONS.has(extension)
        ? 'image'
        : 'unknown';

    return {
      title: info.title ?? 'Instagram post',
      author: info.uploader ?? info.channel ?? 'unknown',
      url,
      type,
      thumbnailUrl: info.thumbnail ?? undefined,
    };
  }

  async downloadVideo(url: string): Promise<DownloadResult> {
    const validation = this.validateUrl(url);
    if (validation._tag === 'Left') {
      return left(validation.left);
    }

    const outputPath = this.generateOutputPath('instagram', 'mp4');

    const methods = [
      {
        name: 'yt-dlp instagram',
        cmd: 'yt-dlp',
        args: [
          '-f',
          'best',
          '--concurrent-fragments',
          '8',
          '--buffer-size',
          '32M',
          '--no-playlist',
          '--no-check-certificate',
          '--quiet',
          '--no-warnings',
          '-o',
          outputPath,
          url,
        ],
      },
      {
        name: 'yt-dlp instagram fast',
        cmd: 'yt-dlp',
        args: [
          '-f',
          'bestvideo+bestaudio/best',
          '--merge-output-format',
          'mp4',
          '--no-playlist',
          '--no-check-certificate',
          '-o',
          outputPath,
          url,
        ],
      },
    ];

    return await this.tryDownloadMethods(methods, outputPath, 'video');
  }

  /**
   * Downloads the resolved still-image slides to temp files.
   *
   * @param imageUrls Slide URLs returned by `getMediaInfo`.
   * @returns One temp file per downloaded slide, capped at `MAX_IMAGE_POST_ITEMS`.
   */
  async downloadImages(
    imageUrls: string[],
  ): Promise<Either<ValidationError | NetworkError, DownloadSuccess[]>> {
    if (imageUrls.length === 0) {
      return left(new ValidationError('El post no contiene imágenes descargables'));
    }

    const files: DownloadSuccess[] = [];
    for (const [index, imageUrl] of imageUrls.slice(0, MAX_IMAGE_POST_ITEMS).entries()) {
      try {
        const buffer = await this.fetchImage(imageUrl);
        const failure = this.imageFailure(buffer);
        if (failure) {
          this.removeFiles(files);
          return left(failure);
        }

        const filePath = this.generateOutputPath(
          `instagram_img_${index}`,
          imageExtensionFromUrl(imageUrl),
        );
        fs.writeFileSync(filePath, buffer);
        files.push({
          filePath,
          size: (buffer.length / (1024 * 1024)).toFixed(2),
          source: 'instagram embed',
        });
      } catch (error) {
        this.removeFiles(files);
        return left(
          new NetworkError(`Error al descargar imagen de Instagram: ${(error as Error).message}`),
        );
      }
    }

    logger.debug(`[Instagram] ${files.length} imagen(es) descargadas`);
    return right(files);
  }

  /** Validates the fetched bytes before writing them to disk. */
  private imageFailure(buffer: Buffer): ValidationError | null {
    if (buffer.length === 0) return new ValidationError('Instagram devolvió una imagen vacía');
    if (buffer.length > MAX_IMAGE_POST_BYTES) {
      return new ValidationError('Imagen de Instagram demasiado grande (máx: 20MB)');
    }
    return null;
  }
}

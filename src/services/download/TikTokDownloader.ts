/**
 * TikTokDownloader.ts
 *
 * OrbitBot services module exposing `TikTokDownloader`, `TikTokVideo`.
 *
 * Downloads go through tikwm first (TikTok answers yt-dlp's webpage request
 * with HTTP 403 from this server). yt-dlp remains the fallback and every
 * yt-dlp call goes through TikTokGuardService: canonical URL memo, serial
 * queue with minimum gap, per-video cache, persistent circuit breaker and
 * impersonation-target rotation — see docs/TIKTOK_403_DEBUG.md for why
 * (TikTok rate-limits bursts from a single IP).
 *
 * @author **Carlos G**
 */

import fs from 'fs';
import type { Either } from '@/utils/either.js';
import { left, right } from '@/utils/either.js';
import {
  DownloadService,
  imageExtensionFromUrl,
  MAX_IMAGE_POST_ITEMS,
  type DownloadError,
  type DownloadResult,
  type DownloadSuccess,
} from './DownloadService.js';
import { NetworkError, ValidationError } from '@/utils/errors.js';
import { logError, logger } from '@/utils/logger.js';
import { ConverterService } from '@/services/media/ConverterService.js';
import { TikTokApi } from './TikTokApi.js';
import {
  extractVideoId,
  mobileApiArgs,
  TikTokBlockedError,
  TikTokGuardService,
} from './TikTokGuard.js';

export interface TikTokVideo {
  title: string;
  author: string;
  url: string;
  thumbnailUrl?: string;
  duration?: string;
  /** TikTok photo slideshows are sent as still images, not as a video. */
  type: 'video' | 'photo';
  imageCount?: number;
}

/** tikwm reports whole seconds; the preview expects `m:ss`. */
function formatDuration(seconds?: number): string | undefined {
  if (!seconds || seconds <= 0) return undefined;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
}

/** Max yt-dlp runs per user request: 3 web retries + 1 mobile-API fallback. */
const MAX_ATTEMPTS = 4;

/** What yt-dlp should produce: the whole video or only its audio track. */
interface YtDlpMode {
  kind: 'audio' | 'video';
  /** Video height cap; unused for audio. */
  quality?: string;
}

/**
 * Shared guard so the queue/breaker/cache state lives across command
 * instances; the first created instance provides the exec bridge (its
 * runCommand), later instances only reuse the guard.
 */
let sharedGuard: TikTokGuardService | null = null;
let execBridge: ((args: string[], timeout: number) => Promise<string>) | null = null;

export class TikTokDownloader extends DownloadService {
  private readonly guard: TikTokGuardService;
  private readonly api: TikTokApi;
  private readonly converter: Pick<ConverterService, 'convertAudio'>;

  constructor(
    guard?: TikTokGuardService,
    api: TikTokApi = new TikTokApi(),
    converter: Pick<ConverterService, 'convertAudio'> = new ConverterService(),
  ) {
    super();
    this.api = api;
    this.converter = converter;
    if (guard) {
      this.guard = guard;
      return;
    }
    if (!sharedGuard) {
      sharedGuard = new TikTokGuardService({
        runYtDlp: (args, timeout) => {
          if (!execBridge) throw new Error('TikTok downloader not initialized');
          return execBridge(args, timeout);
        },
      });
    }
    this.guard = sharedGuard;
    execBridge = (args, timeout) => this.runCommand('yt-dlp', args, timeout);
  }

  protected getDownloadPrefix(): string {
    return 'TikTok';
  }

  isValidUrl(url: string): boolean {
    return /tiktok\.com\//i.test(url) || /vm\.tiktok\.com\//i.test(url);
  }

  async getVideoInfo(url: string): Promise<Either<NetworkError, TikTokVideo>> {
    const validation = this.validateUrl(url);
    if (validation._tag === 'Left') {
      return left(new NetworkError(validation.left.message));
    }

    const canonical = await this.guard.canonical(url);
    try {
      const data = await this.api.info(canonical);
      return right({
        title: data.title?.trim() || (data.images?.length ? 'TikTok photo' : 'TikTok video'),
        author: data.author?.unique_id ?? data.author?.nickname ?? 'unknown',
        url: canonical,
        thumbnailUrl: this.api.absolute(data.cover ?? data.images?.[0]),
        duration: formatDuration(data.duration),
        type: data.images?.length ? 'photo' : 'video',
        imageCount: data.images?.length || undefined,
      });
    } catch (error) {
      logger.debug(`[TikTok] tikwm info failed, using yt-dlp: ${(error as Error).message}`);
    }

    try {
      const videoId = extractVideoId(canonical);
      return await this.guard.guardRun(`info:${videoId ?? canonical}`, async () => {
        const target = await this.guard.impersonateTargetFor(0);
        const output = await this.runCommand(
          'yt-dlp',
          [
            ...this.guard.buildBaseArgs(target),
            '--dump-json',
            '--no-download',
            '--no-playlist',
            '--quiet',
            canonical,
          ],
          30000,
        );
        this.guard.handleSuccess();
        const info = JSON.parse(output.trim().split('\n')[0]);
        return right({
          title: info.title ?? 'TikTok video',
          author: info.uploader ?? info.creator ?? 'unknown',
          url: canonical,
          thumbnailUrl: info.thumbnail ?? undefined,
          duration: info.duration_string ?? undefined,
          type: 'video',
        });
      });
    } catch (error) {
      // Metadata-only failures must not open the breaker: the download can
      // still succeed through tikwm even when this yt-dlp probe is blocked.
      if (error instanceof TikTokBlockedError) {
        return left(new NetworkError(error.message));
      }
      logError('TikTok getVideoInfo', error);
      return left(
        new NetworkError((error as Error).message, {
          originalError: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  }

  async downloadVideo(url: string, quality: string = '720'): Promise<DownloadResult> {
    const validation = this.validateUrl(url);
    if (validation._tag === 'Left') {
      return left(validation.left);
    }

    const canonical = await this.guard.canonical(url);
    const videoId = extractVideoId(canonical);

    // Cached videos are served even while the breaker is open.
    if (videoId) {
      const cached = this.guard.serveFromCache(videoId);
      if (cached) {
        try {
          logger.debug('[TikTok] Serving from cache: ' + videoId);
          return right({
            filePath: cached,
            size: (fs.statSync(cached).size / (1024 * 1024)).toFixed(2),
            source: 'tiktok cache',
          });
        } catch {
          // File vanished between the cache check and the stat — download fresh.
        }
      }
    }

    const outputPath = this.generateOutputPath('tiktok', 'mp4');

    // tikwm resolves and serves the media from its own IPs, so it works even
    // while TikTok blocks this server (the yt-dlp path stays as fallback).
    const apiResult = await this.tryApiDownload(canonical, outputPath, quality, videoId);
    if (apiResult) return apiResult;

    try {
      return await this.guard.guardRun(`file:${videoId ?? canonical}`, () =>
        this.runYtDlpAttempts(canonical, outputPath, { kind: 'video', quality }, videoId),
      );
    } catch (error) {
      this.guard.handleFailure(String((error as Error).message ?? error));
      if (error instanceof TikTokBlockedError) {
        return left(new NetworkError(error.message));
      }
      logError('TikTok downloadVideo', error);
      return left(new NetworkError((error as Error).message));
    }
  }

  /**
   * Downloads every still image of a TikTok photo slideshow.
   *
   * tikwm exposes the slides in `data.images`; there is no yt-dlp fallback
   * because photo posts have no video formats to download.
   *
   * @param url TikTok post or share URL.
   * @returns Temp files for each slide, capped at `MAX_IMAGE_POST_ITEMS`.
   */
  async downloadImages(url: string): Promise<Either<DownloadError, DownloadSuccess[]>> {
    const validation = this.validateUrl(url);
    if (validation._tag === 'Left') return left(validation.left);

    let imageUrls: string[];
    try {
      const canonical = await this.guard.canonical(url);
      const data = await this.api.info(canonical);
      imageUrls = this.absoluteImageUrls(data.images);
    } catch (error) {
      logError('TikTok downloadImages', error);
      return left(new NetworkError((error as Error).message));
    }

    if (imageUrls.length === 0) {
      return left(new ValidationError('El post de TikTok no contiene imágenes'));
    }

    const files: DownloadSuccess[] = [];
    try {
      for (const [index, imageUrl] of imageUrls.entries()) {
        const outputPath = this.generateOutputPath(
          `tiktok_img_${index}`,
          imageExtensionFromUrl(imageUrl),
        );
        await this.api.downloadToFile(imageUrl, outputPath);
        const file = this.imageFile(outputPath);
        if (file._tag === 'Left') {
          this.removeFiles(files);
          return left(file.left);
        }
        files.push(file.right);
      }
      return right(files);
    } catch (error) {
      this.removeFiles(files);
      return left(
        new NetworkError(`Error al descargar imágenes de TikTok: ${(error as Error).message}`),
      );
    }
  }

  /** Resolves and deduplicates tikwm's relative image paths. */
  private absoluteImageUrls(images?: string[] | null): string[] {
    const urls = (images ?? [])
      .map(image => this.api.absolute(image))
      .filter((image): image is string => Boolean(image));
    return [...new Set(urls)].slice(0, MAX_IMAGE_POST_ITEMS);
  }

  /** Validates one downloaded slide and converts it to a success record. */
  private imageFile(outputPath: string): Either<ValidationError, DownloadSuccess> {
    const sizeCheck = this.checkFileSize(outputPath, 'image');
    if (sizeCheck._tag === 'Left') {
      fs.rmSync(outputPath, { force: true });
      return left(sizeCheck.left);
    }
    return right({
      filePath: outputPath,
      size: sizeCheck.right.sizeMB.toString(),
      source: 'tikwm',
    });
  }

  /**
   * Downloads through tikwm. Returns null (and removes any partial file) when
   * the API or its CDN fails, so the caller can fall back to yt-dlp.
   */
  private async tryApiDownload(
    canonical: string,
    outputPath: string,
    quality: string,
    videoId: string | null,
  ): Promise<DownloadResult | null> {
    try {
      const data = await this.api.info(canonical);
      await this.api.downloadToFile(this.api.mediaUrl(data, quality), outputPath);

      if (!fs.existsSync(outputPath) || fs.statSync(outputPath).size === 0) {
        throw new Error('tikwm devolvió un archivo vacío');
      }
      const sizeCheck = this.checkFileSize(outputPath, 'video');
      if (sizeCheck._tag === 'Left') {
        fs.unlinkSync(outputPath);
        return left(sizeCheck.left);
      }

      let filePath = outputPath;
      if (videoId) {
        this.guard.storeInCache(videoId, outputPath);
        filePath = this.guard.serveFromCache(videoId) ?? outputPath;
      }
      return right({
        filePath,
        size: sizeCheck.right.sizeMB.toString(),
        source: 'tikwm',
      });
    } catch (error) {
      if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
      logger.debug(`[TikTok] tikwm download failed, using yt-dlp: ${(error as Error).message}`);
      return null;
    }
  }

  /** Keeps the per-video cache warm: cached files are never deleted. */
  async cleanup(filePath: string, delay: number = 30000): Promise<void> {
    if (this.guard.ownsCachedFile(filePath)) return;
    return super.cleanup(filePath, delay);
  }

  /**
   * Downloads tikwm's audio-only URL and normalizes it to MP3. Returns null
   * (and removes partial files) so the caller can fall back to yt-dlp.
   *
   * @param canonical Canonical post URL (already resolved by the guard).
   * @param outputPath Destination MP3 path.
   * @returns The MP3 result, a size validation error, or null on API failure.
   */
  private async tryApiAudioDownload(
    canonical: string,
    outputPath: string,
  ): Promise<DownloadResult | null> {
    const sourcePath = this.generateOutputPath('tiktok_sound', 'source');
    try {
      const data = await this.api.info(canonical);
      await this.api.downloadToFile(this.api.audioUrl(data), sourcePath);

      if (!fs.existsSync(sourcePath) || fs.statSync(sourcePath).size === 0) {
        throw new Error('tikwm devolvió un audio vacío');
      }

      const mp3 = await this.converter.convertAudio(fs.readFileSync(sourcePath), 'mp3');
      fs.writeFileSync(outputPath, mp3);

      const sizeCheck = this.checkFileSize(outputPath, 'audio');
      if (sizeCheck._tag === 'Left') {
        fs.rmSync(outputPath, { force: true });
        return left(sizeCheck.left);
      }
      return right({
        filePath: outputPath,
        size: sizeCheck.right.sizeMB.toString(),
        source: 'tikwm audio',
      });
    } catch (error) {
      // A stale MP3 here would make the yt-dlp fallback trust a bad file.
      fs.rmSync(outputPath, { force: true });
      logger.debug(`[TikTok] tikwm audio failed, using yt-dlp: ${(error as Error).message}`);
      return null;
    } finally {
      fs.rmSync(sourcePath, { force: true });
    }
  }

  /**
   * Downloads the post's audio as MP3.
   *
   * tikwm exposes the sound in `data.music`, so the primary path avoids
   * yt-dlp's TikTok 403 entirely. When tikwm fails, yt-dlp extracts the audio
   * track behind the same guard as video downloads (serial queue, persistent
   * breaker, impersonation rotation).
   *
   * @param url TikTok post or share URL.
   * @returns Temp MP3 path or a typed download error.
   */
  async downloadAudio(url: string): Promise<DownloadResult> {
    const validation = this.validateUrl(url);
    if (validation._tag === 'Left') return left(validation.left);

    const canonical = await this.guard.canonical(url);
    const videoId = extractVideoId(canonical);
    const outputPath = this.generateOutputPath('tiktok_audio', 'mp3');

    const apiResult = await this.tryApiAudioDownload(canonical, outputPath);
    if (apiResult) return apiResult;

    try {
      return await this.guard.guardRun(`audio:${videoId ?? canonical}`, () =>
        this.runYtDlpAttempts(canonical, outputPath, { kind: 'audio' }, null),
      );
    } catch (error) {
      this.guard.handleFailure(String((error as Error).message ?? error));
      if (error instanceof TikTokBlockedError) {
        return left(new NetworkError(error.message));
      }
      logError('TikTok downloadAudio', error);
      return left(new NetworkError((error as Error).message));
    }
  }

  /**
   * Up to 3 web attempts with a different impersonation target each, then
   * one mobile-API fallback. Block errors open the persistent breaker (the
   * closed→open transition also rotates the cookie jar once); success
   * resets it. The real yt-dlp stderr propagates to the user.
   *
   * Shared by video and audio downloads: only the mode args change, and the
   * per-video cache is video-only (an MP3 must not overwrite the MP4 entry).
   *
   * @param canonical Canonical post URL.
   * @param outputPath Destination file path (mp4 or mp3).
   * @param mode What yt-dlp should produce.
   * @param videoId Cache key for video downloads; null for audio.
   * @returns The downloaded file or the last network error.
   */
  private async runYtDlpAttempts(
    canonical: string,
    outputPath: string,
    mode: YtDlpMode,
    videoId: string | null,
  ): Promise<DownloadResult> {
    let lastError: NetworkError | undefined;

    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      if (attempt > 0) {
        await this.guard.retryDelay();
        logger.debug(`[TikTok] Retry ${attempt} with next impersonation target`);
      }

      const target = await this.guard.impersonateTargetFor(attempt);
      const isMobileFallback = attempt === MAX_ATTEMPTS - 1;
      const args = [
        ...this.guard.buildBaseArgs(target),
        ...(isMobileFallback ? mobileApiArgs() : []),
        ...this.modeArgs(attempt, mode),
        '--no-playlist',
        '--no-check-certificate',
        '--quiet',
        '--no-warnings',
        '-o',
        outputPath,
        canonical,
      ];

      try {
        await this.runCommand('yt-dlp', args, 180000);

        if (!fs.existsSync(outputPath)) {
          lastError = new NetworkError(`yt-dlp terminó sin archivo (${attempt + 1}º intento)`);
          continue;
        }
        const sizeCheck = this.checkFileSize(outputPath, mode.kind);
        if (sizeCheck._tag === 'Left') {
          fs.unlinkSync(outputPath);
          return left(sizeCheck.left);
        }

        this.guard.handleSuccess();
        let filePath = outputPath;
        if (mode.kind === 'video' && videoId) {
          this.guard.storeInCache(videoId, outputPath); // moves the file
          filePath = this.guard.serveFromCache(videoId) ?? outputPath;
        }
        logger.debug(`[TikTok] Download succeeded on attempt ${attempt + 1}`);
        return right({
          filePath,
          size: sizeCheck.right.sizeMB.toString(),
          source: this.sourceLabel(mode, isMobileFallback),
        });
      } catch (error) {
        const stderr = (error as Error).message;
        this.guard.handleFailure(stderr);
        lastError = new NetworkError(stderr, { attempt: attempt + 1 });
        logger.debug(`[TikTok] Attempt ${attempt + 1} failed: ${stderr.slice(0, 200)}`);
      }
    }

    return left(lastError ?? new NetworkError('Descarga de TikTok fallida'));
  }

  /**
   * yt-dlp format arguments for one attempt.
   *
   * Video alternates between a capped best format and a separate
   * video+audio pair; audio extracts the track and lets yt-dlp encode MP3.
   *
   * @param attempt Zero-based attempt index (alternates the video selector).
   * @param mode What yt-dlp should produce.
   * @returns The format/extraction arguments for this attempt.
   */
  private modeArgs(attempt: number, mode: YtDlpMode): string[] {
    if (mode.kind === 'audio') {
      return ['-x', '--audio-format', 'mp3', '--audio-quality', '5'];
    }
    return [
      '-f',
      attempt % 2 === 0
        ? `best[height<=${mode.quality ?? '720'}]/best`
        : 'bestvideo+bestaudio/best',
      '--merge-output-format',
      'mp4',
    ];
  }

  /**
   * Download source label shown in logs and error metadata.
   *
   * @param mode What yt-dlp produced.
   * @param isMobileFallback Whether the mobile-API route was used.
   * @returns The label for the result.
   */
  private sourceLabel(mode: YtDlpMode, isMobileFallback: boolean): string {
    const kind = mode.kind === 'audio' ? ' audio' : '';
    return isMobileFallback ? `yt-dlp tiktok${kind} mobile api` : `yt-dlp tiktok${kind}`;
  }
}

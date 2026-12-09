/**
 * TikTokDownloader.audio.test.ts
 *
 * Pins the audio-only route: tikwm's `data.music` is the primary source,
 * `yt-dlp -x` is the guarded fallback, and invalid URLs never reach either.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { extractLeft, extractRight, isLeft, isRight } from '../../../src/utils/either.js';
import { TikTokApi, type TikTokApiData } from '../../../src/services/download/TikTokApi.js';
import { TikTokDownloader } from '../../../src/services/download/TikTokDownloader.js';
import { TikTokGuardService } from '../../../src/services/download/TikTokGuard.js';
import type { ConverterService } from '../../../src/services/media/ConverterService.js';

const CANONICAL = 'https://www.tiktok.com/@user/video/7696749231666760967';
const TARGETS_OUTPUT = 'chrome ✓\nsafari17_0 ✓\n';

/** tikwm stub: returns a fixed payload and records CDN downloads. */
class FakeTikTokApi extends TikTokApi {
  public infoCalls = 0;
  public downloadCalls: string[] = [];

  constructor(private readonly payload: TikTokApiData | Error) {
    super(() => Promise.reject(new Error('fetch disabled in this test')));
  }

  override async info(): Promise<TikTokApiData> {
    this.infoCalls++;
    if (this.payload instanceof Error) throw this.payload;
    return this.payload;
  }

  override async downloadToFile(mediaUrl: string, filePath: string): Promise<void> {
    this.downloadCalls.push(mediaUrl);
    fs.writeFileSync(filePath, 'sound-bytes');
  }
}

/** Records yt-dlp args and writes a fake file, like the real download would. */
class AudioTestDownloader extends TikTokDownloader {
  public commands: string[][] = [];
  public failDownloads = false;

  constructor(
    guard: TikTokGuardService,
    api: TikTokApi,
    converter: Pick<ConverterService, 'convertAudio'>,
  ) {
    super(guard, api, converter);
  }

  /** Public bridge the guard uses instead of spawning yt-dlp. */
  public exec(args: string[]): Promise<string> {
    return this.runCommand('yt-dlp', args);
  }

  protected runCommand(cmd: string, args: string[]): Promise<string> {
    void cmd;
    this.commands.push(args);
    if (args.includes('--list-impersonate-targets')) return Promise.resolve(TARGETS_OUTPUT);
    if (this.failDownloads) return Promise.reject(new Error('yt-dlp exploded'));
    fs.writeFileSync(args[args.indexOf('-o') + 1], 'downloaded-audio');
    return Promise.resolve('');
  }
}

describe('TikTokDownloader.downloadAudio', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tiktok-audio-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  /** Builds a downloader whose yt-dlp calls are recorded, not spawned. */
  function createDownloader(
    api: TikTokApi,
    convertAudio: Pick<ConverterService, 'convertAudio'>['convertAudio'],
  ): AudioTestDownloader {
    let downloader: AudioTestDownloader;
    const guard = new TikTokGuardService({
      runYtDlp: args => downloader.exec(args),
      cacheDir: path.join(tmpDir, 'cache'),
      cookiesPath: path.join(tmpDir, 'tiktok_cookies.txt'),
      breakerPath: path.join(tmpDir, 'tiktok_breaker.json'),
      minGapMs: 10,
      jitterMs: 0,
      sleep: async () => undefined,
    });
    downloader = new AudioTestDownloader(guard, api, { convertAudio });
    return downloader;
  }

  it('downloads the sound through tikwm and normalizes it to MP3', async () => {
    const api = new FakeTikTokApi({ music: '/music/sound.mp3' });
    const convertAudio = vi.fn(async () => Buffer.from('mp3-bytes'));
    const downloader = createDownloader(api, convertAudio);

    const result = await downloader.downloadAudio(CANONICAL);

    expect(isRight(result)).toBe(true);
    expect(extractRight(result).source).toBe('tikwm audio');
    expect(fs.readFileSync(extractRight(result).filePath, 'utf8')).toBe('mp3-bytes');
    expect(api.downloadCalls).toEqual(['https://www.tikwm.com/music/sound.mp3']);
    expect(convertAudio).toHaveBeenCalledWith(Buffer.from('sound-bytes'), 'mp3');
    expect(
      downloader.commands.filter(args => !args.includes('--list-impersonate-targets')),
    ).toHaveLength(0);

    fs.rmSync(extractRight(result).filePath, { force: true });
  });

  it('falls back to guarded yt-dlp when tikwm has no audio URL', async () => {
    const api = new FakeTikTokApi({ play: '/video/sd.mp4' });
    const downloader = createDownloader(api, vi.fn());

    const result = await downloader.downloadAudio(CANONICAL);

    expect(isRight(result)).toBe(true);
    expect(extractRight(result).source).toBe('yt-dlp tiktok audio');
    const downloadArgs = downloader.commands.find(args => args.includes('-x'));
    expect(downloadArgs).toEqual(
      expect.arrayContaining(['-x', '--audio-format', 'mp3', '--audio-quality', '5']),
    );
    expect(downloadArgs).toContain('--cookies');

    fs.rmSync(extractRight(result).filePath, { force: true });
  });

  it('falls back to yt-dlp when tikwm is unreachable', async () => {
    const api = new FakeTikTokApi(new Error('tikwm down'));
    const downloader = createDownloader(api, vi.fn());

    const result = await downloader.downloadAudio(CANONICAL);

    expect(isRight(result)).toBe(true);
    expect(extractRight(result).source).toBe('yt-dlp tiktok audio');

    fs.rmSync(extractRight(result).filePath, { force: true });
  });

  it('reports the real yt-dlp error when every route fails', async () => {
    const api = new FakeTikTokApi(new Error('tikwm down'));
    const downloader = createDownloader(api, vi.fn());
    downloader.failDownloads = true;

    const result = await downloader.downloadAudio(CANONICAL);

    expect(isLeft(result)).toBe(true);
    expect(extractLeft(result).message).toContain('yt-dlp exploded');
  });

  it('rejects option-like URLs before touching the API', async () => {
    const api = new FakeTikTokApi({ music: '/music/sound.mp3' });
    const downloader = createDownloader(api, vi.fn());

    const result = await downloader.downloadAudio('--exec=tiktok.com/x');

    expect(isLeft(result)).toBe(true);
    expect(api.infoCalls).toBe(0);
    expect(downloader.commands).toHaveLength(0);
  });
});

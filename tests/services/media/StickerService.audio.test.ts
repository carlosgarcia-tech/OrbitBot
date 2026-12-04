/**
 * StickerService.audio.test.ts
 *
 * Real ffmpeg round-trips for `createAudioSticker`: the parts must be a valid
 * webp sticker plus ogg/opus mono 48 kHz audio, cut to the configured limit,
 * under WhatsApp's 1 MB ceiling, and never leave `as-*` temp files behind.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawnSync } from 'child_process';
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  symlinkSync,
  mkdirSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  StickerService,
  audioBitrateForSeconds,
  isAnimatedWebp,
} from '@/services/media/StickerService.js';
import { webpAnimationDuration, webpFrameDelays } from '../../helpers/image.js';

const TEMP_DIR = './data/temp';
/** WhatsApp's combined limit for a sticker message. */
const MAX_BYTES = 500_000;

let dir: string;
let withAudio: Buffer;
let longVideo: Buffer;
let heavyVideo: Buffer;
let silent: Buffer;
let image: Buffer;
let shortAudio: Buffer;
let longAudio: Buffer;
let mp3Audio: Buffer;
let tinyAudio: Buffer;
let barelyAudio: Buffer;
let shortVideo: Buffer;
let solidVideo: Buffer;
let minuteVideo: Buffer;
let noisyImage: Buffer;
let fiveSecondVideo: Buffer;
let thirtySecondAudio: Buffer;
let saturatedAudio: Buffer;
let mixedLength: Buffer;
let mixedWebm: Buffer;
let animatedSticker: Buffer;
let noisySticker: Buffer;
let staticSticker: Buffer;

/** Runs ffmpeg and throws with stderr when it fails. */
function ff(args: string[]): void {
  const result = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args]);
  // A missing ffmpeg leaves stderr null, so report the spawn error itself.
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(result.stderr.toString());
}

/** Duration in seconds as reported by ffprobe. */
function duration(file: string): number {
  const result = spawnSync('ffprobe', [
    '-v',
    'error',
    '-show_entries',
    'format=duration',
    '-of',
    'csv=p=0',
    file,
  ]);
  return Number(result.stdout.toString().trim());
}

/** Total animation duration in seconds, from the webp frame delays. */
async function stickerSeconds(webp: Buffer): Promise<number> {
  return webpAnimationDuration(webp) / 1000;
}

function audioStream(file: string): string {
  const result = spawnSync('ffprobe', [
    '-v',
    'error',
    '-select_streams',
    'a:0',
    '-show_entries',
    'stream=codec_name,channels,sample_rate',
    '-of',
    'csv=p=0',
    file,
  ]);
  return result.stdout.toString().trim();
}

/** Highest decoded sample as a fraction of full scale (0–1). */
function peakAmplitude(file: string): number {
  const result = spawnSync('ffmpeg', [
    '-v',
    'error',
    '-i',
    file,
    '-ac',
    '1',
    '-ar',
    '48000',
    '-f',
    's16le',
    'pipe:1',
  ]);
  const pcm = result.stdout;
  let peak = 0;
  for (let offset = 0; offset + 1 < pcm.length; offset += 2) {
    peak = Math.max(peak, Math.abs(pcm.readInt16LE(offset)));
  }
  return peak / 32768;
}

function isWebp(buffer: Buffer): boolean {
  return (
    buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP'
  );
}

function audioTempFiles(): string[] {
  return readdirSync(TEMP_DIR).filter(name => name.startsWith('as-'));
}

/** Creates a bin dir with only the given binaries, to hide the rest. */
function binDirWith(names: string[]): string {
  const bin = mkdtempSync(join(tmpdir(), 'audio-bin-'));
  for (const name of names) {
    const resolved = spawnSync('sh', ['-c', `command -v ${name}`])
      .stdout.toString()
      .trim();
    symlinkSync(resolved, join(bin, name));
  }
  return bin;
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'audio-sticker-'));
  const withAudioPath = join(dir, 'with-audio.mp4');
  const longVideoPath = join(dir, 'long-video.mp4');
  const heavyVideoPath = join(dir, 'heavy-video.mp4');
  const silentPath = join(dir, 'silent.mp4');
  const imagePath = join(dir, 'image.png');
  const shortPath = join(dir, 'short.ogg');
  const longPath = join(dir, 'long.ogg');
  const mp3Path = join(dir, 'audio.mp3');

  ff([
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=2:size=160x160:rate=12',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=2',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-shortest',
    withAudioPath,
  ]);
  ff([
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=25:size=160x160:rate=10',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=25',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-shortest',
    longVideoPath,
  ]);
  // Heavy short clip: strong detail over the whole frame, so even the lowest
  // quality pass is over budget and the clip must be shortened.
  ff([
    '-f',
    'lavfi',
    '-i',
    'testsrc2=duration=9:size=640x360:rate=30',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=9',
    '-vf',
    'noise=alls=80:allf=t',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-crf',
    '18',
    '-c:a',
    'aac',
    '-shortest',
    heavyVideoPath,
  ]);
  ff([
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=2:size=160x160:rate=12',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    silentPath,
  ]);
  ff(['-f', 'lavfi', '-i', 'testsrc=duration=1:size=256x256', '-frames:v', '1', imagePath]);
  ff(['-f', 'lavfi', '-i', 'sine=frequency=880:duration=2', '-c:a', 'libopus', shortPath]);
  ff(['-f', 'lavfi', '-i', 'sine=frequency=880:duration=65', '-c:a', 'libopus', longPath]);
  ff(['-f', 'lavfi', '-i', 'sine=frequency=660:duration=2', '-c:a', 'libmp3lame', mp3Path]);

  const tinyPath = join(dir, 'tiny.ogg');
  const barelyPath = join(dir, 'barely.ogg');
  const shortVideoPath = join(dir, 'short-video.mp4');
  ff(['-f', 'lavfi', '-i', 'sine=frequency=520:duration=0.4', '-c:a', 'libopus', tinyPath]);
  ff(['-f', 'lavfi', '-i', 'sine=frequency=520:duration=1.2', '-c:a', 'libopus', barelyPath]);
  ff([
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=3:size=160x160:rate=12',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    shortVideoPath,
  ]);

  const minuteVideoPath = join(dir, 'minute-video.mp4');
  ff([
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=61:size=160x160:rate=8',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=61',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-shortest',
    minuteVideoPath,
  ]);

  const fiveSecondPath = join(dir, 'five-seconds.mp4');
  ff([
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=5:size=160x160:rate=12',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    fiveSecondPath,
  ]);

  const thirtySecondPath = join(dir, 'thirty-seconds.ogg');
  ff(['-f', 'lavfi', '-i', 'sine=frequency=440:duration=30', '-c:a', 'libopus', thirtySecondPath]);

  // One container whose video ends at 2s but whose audio runs to 10s: the
  // container duration is the audio, not how long the visual can animate.
  const mixedPath = join(dir, 'mixed-length.mp4');
  ff([
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=2:size=160x160:rate=12',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=10',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    mixedPath,
  ]);

  // webm reports no per-stream duration, unlike mp4.
  const mixedWebmPath = join(dir, 'mixed-length.webm');
  ff([
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=2:size=160x160:rate=12',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=10',
    '-c:v',
    'libvpx',
    '-c:a',
    'libopus',
    mixedWebmPath,
  ]);

  const saturatedPath = join(dir, 'saturated.ogg');
  ff([
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=440:duration=5',
    '-af',
    'volume=10',
    '-c:a',
    'libopus',
    saturatedPath,
  ]);

  const noisyImagePath = join(dir, 'noisy.png');
  ff([
    '-f',
    'lavfi',
    '-i',
    'testsrc2=duration=1:size=512x512',
    '-vf',
    'noise=alls=60:allf=t',
    '-frames:v',
    '1',
    noisyImagePath,
  ]);

  const solidVideoPath = join(dir, 'solid-video.mp4');
  // A fixed picture collapses to a static webp: no frame changes to animate.
  ff([
    '-f',
    'lavfi',
    '-i',
    'color=c=blue:duration=2:size=160x160:rate=12',
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    solidVideoPath,
  ]);

  // Animated sticker: a two-second webp with its own timing and alpha, the
  // shape a quoted sticker arrives in.
  const stickerFrames = join(dir, 'sticker-frames');
  mkdirSync(stickerFrames, { recursive: true });
  ff([
    '-f',
    'lavfi',
    '-i',
    'testsrc=duration=2:size=160x160:rate=10',
    join(stickerFrames, '%03d.png'),
  ]);
  const stickerFrameFiles = readdirSync(stickerFrames)
    .filter(name => name.endsWith('.png'))
    .sort()
    .map(name => join(stickerFrames, name));
  const animatedStickerPath = join(dir, 'animated-sticker.webp');
  const animated = spawnSync('img2webp', [
    '-loop',
    '0',
    '-d',
    '100',
    '-lossy',
    '-q',
    '70',
    ...stickerFrameFiles,
    '-o',
    animatedStickerPath,
  ]);
  if (animated.error) throw animated.error;
  if (animated.status !== 0) {
    throw new Error(animated.stderr?.toString() ?? `img2webp exited with ${animated.status}`);
  }

  // Busy two-second sticker: over any audio budget, so it must be re-encoded.
  const noisyFrames = join(dir, 'noisy-sticker-frames');
  mkdirSync(noisyFrames, { recursive: true });
  ff([
    '-f',
    'lavfi',
    '-i',
    'testsrc2=duration=2:size=320x320:rate=10',
    '-vf',
    'noise=alls=70:allf=t',
    join(noisyFrames, '%03d.png'),
  ]);
  const noisyFrameFiles = readdirSync(noisyFrames)
    .filter(name => name.endsWith('.png'))
    .sort()
    .map(name => join(noisyFrames, name));
  const noisyStickerPath = join(dir, 'noisy-sticker.webp');
  const noisy = spawnSync('img2webp', [
    '-loop',
    '0',
    '-d',
    '100',
    '-lossy',
    '-q',
    '100',
    ...noisyFrameFiles,
    '-o',
    noisyStickerPath,
  ]);
  if (noisy.status !== 0) throw new Error(noisy.stderr.toString());

  const staticStickerPath = join(dir, 'static-sticker.webp');
  ff(['-f', 'lavfi', '-i', 'testsrc=duration=1:size=512x512', '-frames:v', '1', staticStickerPath]);

  withAudio = readFileSync(withAudioPath);
  longVideo = readFileSync(longVideoPath);
  heavyVideo = readFileSync(heavyVideoPath);
  silent = readFileSync(silentPath);
  image = readFileSync(imagePath);
  shortAudio = readFileSync(shortPath);
  longAudio = readFileSync(longPath);
  mp3Audio = readFileSync(mp3Path);
  tinyAudio = readFileSync(tinyPath);
  barelyAudio = readFileSync(barelyPath);
  shortVideo = readFileSync(shortVideoPath);
  solidVideo = readFileSync(solidVideoPath);
  minuteVideo = readFileSync(minuteVideoPath);
  noisyImage = readFileSync(noisyImagePath);
  fiveSecondVideo = readFileSync(fiveSecondPath);
  thirtySecondAudio = readFileSync(thirtySecondPath);
  saturatedAudio = readFileSync(saturatedPath);
  mixedLength = readFileSync(mixedPath);
  mixedWebm = readFileSync(mixedWebmPath);
  animatedSticker = readFileSync(animatedStickerPath);
  noisySticker = readFileSync(noisyStickerPath);
  staticSticker = readFileSync(staticStickerPath);
}, 60_000);

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('StickerService.createAudioSticker', () => {
  const service = new StickerService();

  it('builds an animated webp and ogg/opus audio from a video with sound', async () => {
    const parts = await service.createAudioSticker({ visual: withAudio });

    expect(isWebp(parts.sticker)).toBe(true);
    expect(parts.sticker.includes('ANIM')).toBe(true);
    expect(parts.audio.subarray(0, 4).toString()).toBe('OggS');
    expect(parts.isAnimated).toBe(true);
    expect(parts.width).toBe(320);
    expect(parts.height).toBe(320);

    const audioPath = join(dir, 'probe-1.ogg');
    writeFileSync(audioPath, parts.audio);
    // Opus always decodes at 48 kHz; the encoder now feeds it 48 kHz mono.
    expect(audioStream(audioPath)).toBe('opus,48000,1');
    expect(duration(audioPath)).toBeGreaterThan(1.5);
    expect(parts.seconds).toBeGreaterThanOrEqual(1);
    expect(parts.waveform).toHaveLength(64);
  }, 60_000);

  it('keeps the whole visual for a long clip', async () => {
    const parts = await service.createAudioSticker({ visual: longVideo });

    expect(parts.isAnimated).toBe(true);
    expect(await stickerSeconds(parts.sticker)).toBeGreaterThan(24);
  }, 60_000);

  it('animates fifty seconds of a minute-long source', async () => {
    const parts = await service.createAudioSticker({ visual: minuteVideo });

    expect(parts.isAnimated).toBe(true);
    expect(parts.seconds).toBe(50);
    expect(await stickerSeconds(parts.sticker)).toBeGreaterThan(48);
    expect(await stickerSeconds(parts.sticker)).toBeLessThanOrEqual(50.2);
    expect(parts.sticker.length + parts.audio.length).toBeLessThanOrEqual(MAX_BYTES);
  }, 180_000);

  it('fits a heavy 9s video instead of failing', async () => {
    const parts = await service.createAudioSticker({ visual: heavyVideo });

    expect(parts.isAnimated).toBe(true);
    expect(parts.sticker.length + parts.audio.length).toBeLessThanOrEqual(MAX_BYTES);
    expect(parts.seconds).toBeGreaterThanOrEqual(1);
  }, 90_000);

  it('rejects a video without an audio track', async () => {
    await expect(service.createAudioSticker({ visual: silent })).rejects.toThrow('NO_AUDIO');
  }, 30_000);

  it('rejects an image when no audio is supplied', async () => {
    await expect(service.createAudioSticker({ visual: image })).rejects.toThrow('NO_AUDIO');
  }, 30_000);

  it('combines a still image with supplied audio', async () => {
    const parts = await service.createAudioSticker({ visual: image, audio: shortAudio });

    expect(isWebp(parts.sticker)).toBe(true);
    expect(parts.audio.subarray(0, 4).toString()).toBe('OggS');
    expect(parts.isAnimated).toBe(false);
    expect(parts.width).toBe(512);
    expect(parts.height).toBe(512);
  }, 30_000);

  it('keeps sub-second audio intact and reports the wire minimum', async () => {
    const parts = await service.createAudioSticker({ visual: image, audio: tinyAudio });

    const audioPath = join(dir, 'probe-tiny.ogg');
    writeFileSync(audioPath, parts.audio);
    expect(parts.seconds).toBe(1); // uint32 seconds cannot express 0.4
    expect(duration(audioPath)).toBeLessThan(0.7); // no silence padding
  }, 30_000);

  it('cuts the animated visual to the real audio length', async () => {
    const parts = await service.createAudioSticker({ visual: shortVideo, audio: tinyAudio });

    expect(parts.isAnimated).toBe(true);
    // Old ceil turned 0.4s into a 1s visual, which looked looped.
    expect(await stickerSeconds(parts.sticker)).toBeLessThan(0.7);
    expect(parts.seconds).toBe(1);
  }, 60_000);

  it('loops a short visual instead of freezing its last frame', async () => {
    const parts = await service.createAudioSticker({
      visual: fiveSecondVideo,
      audio: thirtySecondAudio,
    });

    const delay = webpFrameDelays(parts.sticker);
    const total = delay.reduce((sum, ms) => sum + ms, 0) / 1000;
    expect(parts.seconds).toBe(30);
    expect(total).toBeGreaterThanOrEqual(4.5);
    expect(total).toBeLessThanOrEqual(5.5);
    expect(Math.max(...delay)).toBeLessThanOrEqual(500);
  }, 120_000);

  it('measures the video stream, not a longer audio track in the same file', async () => {
    const parts = await service.createAudioSticker({ visual: mixedLength });

    const delay = webpFrameDelays(parts.sticker);
    expect(parts.seconds).toBe(10);
    expect(delay.reduce((sum, ms) => sum + ms, 0) / 1000).toBeLessThanOrEqual(2.5);
    expect(Math.max(...delay)).toBeLessThanOrEqual(500);
  }, 60_000);

  it('caps an HD sticker at ten seconds and stays within the budget', async () => {
    const parts = await service.createAudioSticker({
      visual: mixedWebm,
      audio: longAudio,
      hd: true,
      maxSeconds: 30,
    });

    const track = join(dir, 'hd-track.ogg');
    writeFileSync(track, parts.audio);

    expect(parts.seconds).toBe(10);
    expect(duration(track)).toBeLessThanOrEqual(10);
    expect(duration(track)).toBeGreaterThan(9.9);
    expect(await stickerSeconds(parts.sticker)).toBeLessThanOrEqual(10);
    expect(parts.sticker.length + parts.audio.length).toBeLessThanOrEqual(500_000 - 2048);
  }, 120_000);

  it('uses a bigger canvas for HD than for a regular short clip', async () => {
    const regular = await service.createAudioSticker({ visual: mixedWebm });
    const hd = await service.createAudioSticker({ visual: mixedWebm, hd: true });

    expect(regular.width).toBe(320);
    expect(hd.width).toBe(512);
  }, 120_000);

  it('adds audio to an existing animated sticker without decoding it', async () => {
    const parts = await service.createAudioSticker({ visual: animatedSticker, audio: shortAudio });

    expect(parts.isAnimated).toBe(true);
    expect(parts.sticker).toEqual(animatedSticker);
    expect(parts.width).toBe(160);
    expect(parts.height).toBe(160);
    expect(await stickerSeconds(parts.sticker)).toBeGreaterThan(1.8);
    expect(await stickerSeconds(parts.sticker)).toBeLessThanOrEqual(2.2);
    expect(parts.sticker.length + parts.audio.length).toBeLessThanOrEqual(MAX_BYTES - 2048);
  }, 30_000);

  it('loops an animated sticker under a longer track instead of freezing it', async () => {
    const parts = await service.createAudioSticker({
      visual: animatedSticker,
      audio: thirtySecondAudio,
    });

    const delay = webpFrameDelays(parts.sticker);
    const total = delay.reduce((sum, ms) => sum + ms, 0) / 1000;
    expect(parts.seconds).toBe(30);
    expect(total).toBeGreaterThanOrEqual(1.8);
    expect(total).toBeLessThanOrEqual(2.2);
    expect(Math.max(...delay)).toBeLessThanOrEqual(500);
  }, 60_000);

  it('caps an HD animated sticker at ten seconds', async () => {
    const parts = await service.createAudioSticker({
      visual: animatedSticker,
      audio: longAudio,
      hd: true,
    });

    const track = join(dir, 'animated-hd-track.ogg');
    writeFileSync(track, parts.audio);

    expect(parts.seconds).toBe(10);
    expect(duration(track)).toBeLessThanOrEqual(10);
    expect(await stickerSeconds(parts.sticker)).toBeLessThanOrEqual(10);
  }, 60_000);

  it('shrinks an oversized animated sticker to fit the audio', async () => {
    const parts = await service.createAudioSticker({ visual: noisySticker, audio: longAudio });

    expect(parts.isAnimated).toBe(true);
    expect(parts.sticker.length + parts.audio.length).toBeLessThanOrEqual(MAX_BYTES - 2048);
  }, 120_000);

  it('combines a static webp sticker with audio', async () => {
    const parts = await service.createAudioSticker({ visual: staticSticker, audio: shortAudio });

    expect(parts.isAnimated).toBe(false);
    expect(parts.width).toBe(512);
    expect(parts.sticker.length + parts.audio.length).toBeLessThanOrEqual(MAX_BYTES - 2048);
  }, 30_000);

  it('does not freeze a short webm video under a longer audio track', async () => {
    const parts = await service.createAudioSticker({ visual: mixedWebm });

    const delay = webpFrameDelays(parts.sticker);
    expect(parts.seconds).toBe(10);
    expect(delay.reduce((sum, ms) => sum + ms, 0) / 1000).toBeLessThanOrEqual(2.5);
    expect(Math.max(...delay)).toBeLessThanOrEqual(500);
  }, 60_000);

  it('does not inflate a barely-over-one-second clip to two', async () => {
    const parts = await service.createAudioSticker({ visual: shortVideo, audio: barelyAudio });

    expect(parts.seconds).toBe(1); // rounds to the closest second, not up
    expect(await stickerSeconds(parts.sticker)).toBeLessThan(1.5);
  }, 60_000);

  it('uses supplied audio even when the video has none', async () => {
    const parts = await service.createAudioSticker({ visual: silent, audio: mp3Audio });

    expect(isWebp(parts.sticker)).toBe(true);
    expect(parts.audio.length).toBeGreaterThan(0);
  }, 30_000);

  it('caps audio at 50 seconds by default', async () => {
    const parts = await service.createAudioSticker({ visual: image, audio: longAudio });

    const audioPath = join(dir, 'probe-long.ogg');
    writeFileSync(audioPath, parts.audio);
    expect(duration(audioPath)).toBeLessThanOrEqual(50.2);
    expect(parts.seconds).toBe(50);
  }, 30_000);

  it('keeps fifty seconds of audio under 200,000 bytes', async () => {
    const parts = await service.createAudioSticker({ visual: image, audio: longAudio });

    expect(parts.audio.length).toBeLessThan(200_000);
  }, 60_000);

  it('limits the peak of a saturated source below clipping', async () => {
    const parts = await service.createAudioSticker({ visual: image, audio: saturatedAudio });

    const audioPath = join(dir, 'probe-saturated.ogg');
    writeFileSync(audioPath, parts.audio);
    expect(peakAmplitude(audioPath)).toBeLessThan(0.95);
  }, 60_000);

  it('fits a detailed image under the budget with a minute of audio', async () => {
    const parts = await service.createAudioSticker({ visual: noisyImage, audio: longAudio });

    expect(parts.isAnimated).toBe(false);
    expect(parts.sticker.length + parts.audio.length).toBeLessThanOrEqual(MAX_BYTES);
  }, 60_000);

  it('honours a custom maxSeconds', async () => {
    const parts = await service.createAudioSticker({
      visual: image,
      audio: longAudio,
      maxSeconds: 5,
    });

    const audioPath = join(dir, 'probe-5s.ogg');
    writeFileSync(audioPath, parts.audio);
    expect(duration(audioPath)).toBeLessThanOrEqual(5.2);
  }, 30_000);

  it('rejects garbage audio and leaves no temp files', async () => {
    const before = audioTempFiles();

    await expect(
      service.createAudioSticker({ visual: image, audio: Buffer.from('definitely not audio') }),
    ).rejects.toThrow();

    expect(audioTempFiles()).toEqual(before);
  }, 30_000);

  it('keeps sticker plus audio under 500 KB', async () => {
    for (const opts of [
      { visual: withAudio },
      { visual: image, audio: shortAudio },
      { visual: silent, audio: mp3Audio },
    ]) {
      const parts = await service.createAudioSticker(opts);
      expect(parts.sticker.length + parts.audio.length).toBeLessThanOrEqual(MAX_BYTES);
    }
  }, 60_000);

  it('cleans its temp files after success', async () => {
    const before = audioTempFiles();

    await service.createAudioSticker({ visual: withAudio });

    expect(audioTempFiles()).toEqual(before);
  }, 30_000);

  it('reports IMG2WEBP_MISSING when the system binary is absent', async () => {
    const bin = binDirWith(['ffmpeg', 'ffprobe']);
    const originalPath = process.env.PATH;
    process.env.PATH = bin;
    try {
      await expect(service.createAudioSticker({ visual: withAudio })).rejects.toThrow(
        'IMG2WEBP_MISSING',
      );
    } finally {
      process.env.PATH = originalPath;
      rmSync(bin, { recursive: true, force: true });
    }
  }, 60_000);

  it('keeps a fixed video as a static sticker with its real size', async () => {
    const parts = await service.createAudioSticker({ visual: solidVideo, audio: shortAudio });

    expect(isWebp(parts.sticker)).toBe(true);
    expect(parts.isAnimated).toBe(false);
    expect(parts.width).toBe(320);
    expect(parts.height).toBe(320);
  }, 60_000);
});

describe('isAnimatedWebp', () => {
  it('detects an animated sticker', () => {
    expect(isAnimatedWebp(animatedSticker)).toBe(true);
  });

  it('rejects a still webp and short or foreign buffers', () => {
    expect(isAnimatedWebp(staticSticker)).toBe(false);
    expect(isAnimatedWebp(Buffer.from('RIFF'))).toBe(false);
    expect(isAnimatedWebp(Buffer.from('not a webp file at all'))).toBe(false);
  });
});

describe('audioBitrateForSeconds', () => {
  it('lowers the bitrate as the clip gets longer', () => {
    expect(audioBitrateForSeconds(5)).toBe('64k');
    expect(audioBitrateForSeconds(10)).toBe('64k');
    expect(audioBitrateForSeconds(10.1)).toBe('48k');
    expect(audioBitrateForSeconds(15)).toBe('48k');
    expect(audioBitrateForSeconds(15.1)).toBe('40k');
    expect(audioBitrateForSeconds(20)).toBe('40k');
    expect(audioBitrateForSeconds(20.1)).toBe('32k');
    expect(audioBitrateForSeconds(30)).toBe('32k');
    expect(audioBitrateForSeconds(30.1)).toBe('28k');
    expect(audioBitrateForSeconds(45)).toBe('28k');
    expect(audioBitrateForSeconds(45.1)).toBe('24k');
    expect(audioBitrateForSeconds(60)).toBe('24k');
  });

  it('assumes the worst case when the length is unknown', () => {
    expect(audioBitrateForSeconds(0)).toBe('24k');
    expect(audioBitrateForSeconds(Number.NaN)).toBe('24k');
  });
});

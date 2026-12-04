/**
 * image.ts
 *
 * Test-only image helpers backed by `@napi-rs/canvas`.
 *
 * The production code no longer imports sharp: stickers are encoded with
 * ffmpeg and the dev card with resvg + canvas. Tests used sharp to build
 * fixtures and inspect pixels; this module keeps that coverage without adding
 * a native dependency that Termux cannot install.
 *
 * @author **Carlos G**
 */

import { createCanvas, loadImage } from '@napi-rs/canvas';

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export interface Rgba extends Rgb {
  a: number;
}

export interface Pixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

function cssColor(color: Rgb | string): string {
  return typeof color === 'string' ? color : `rgb(${color.r}, ${color.g}, ${color.b})`;
}

/** Solid-colour PNG, used as a sticker source. */
export function solidPng(width: number, height: number, color: Rgb | string): Buffer {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = cssColor(color);
  ctx.fillRect(0, 0, width, height);
  return canvas.toBuffer('image/png');
}

/** Solid-colour WebP, used when the test needs a webp input rather than PNG. */
export function solidWebp(width: number, height: number, color: Rgb | string): Buffer {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = cssColor(color);
  ctx.fillRect(0, 0, width, height);
  return canvas.toBuffer('image/webp', 80);
}

/** PNG with a transparent border and a solid centre, to check alpha survives. */
export function transparentPng(width: number, height: number, color: Rgb | string): Buffer {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = cssColor(color);
  ctx.fillRect(width / 4, height / 4, width / 2, height / 2);
  return canvas.toBuffer('image/png');
}

/** PNG with a green strip at the top and red below, to detect top cropping. */
export function topStripedImage(width: number, height: number): Buffer {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'rgb(200, 30, 30)';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = 'rgb(0, 220, 0)';
  ctx.fillRect(0, 0, width, Math.round(height * 0.15));
  return canvas.toBuffer('image/png');
}

/** Decoded RGBA pixels of the first frame. */
export async function loadPixels(buffer: Buffer): Promise<Pixels> {
  const image = await loadImage(buffer);
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  const { data } = ctx.getImageData(0, 0, image.width, image.height);
  return { data, width: image.width, height: image.height };
}

/** Dimensions of the first frame. */
export async function dimensions(buffer: Buffer): Promise<{ width: number; height: number }> {
  const image = await loadImage(buffer);
  return { width: image.width, height: image.height };
}

/** RGBA of one pixel of the first frame. */
export async function pixel(buffer: Buffer, x: number, y: number): Promise<Rgba> {
  const { data, width } = await loadPixels(buffer);
  const i = (y * width + x) * 4;
  return {
    r: data[i] ?? 0,
    g: data[i + 1] ?? 0,
    b: data[i + 2] ?? 0,
    a: data[i + 3] ?? 0,
  };
}

/** RGB of the centre pixel of a sticker. */
export async function centrePixel(buffer: Buffer): Promise<Rgb> {
  const { data, width, height } = await loadPixels(buffer);
  const x = Math.floor(width / 2);
  const y = Math.floor(height / 2);
  const i = (y * width + x) * 4;
  return { r: data[i] ?? 0, g: data[i + 1] ?? 0, b: data[i + 2] ?? 0 };
}

/**
 * Per-frame delays (ms) read from the WebP `ANMF` chunks.
 *
 * The animation payload stores each duration as a 24-bit little-endian value
 * at offset 12 of the frame header. Parsing it directly keeps the animation
 * assertions independent from any image library.
 */
export function webpFrameDelays(buffer: Buffer): number[] {
  if (buffer.length < 12) return [];
  if (buffer.toString('ascii', 0, 4) !== 'RIFF') return [];
  if (buffer.toString('ascii', 8, 12) !== 'WEBP') return [];

  const delays: number[] = [];
  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const fourCC = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    const payload = offset + 8;
    if (fourCC === 'ANMF' && size >= 16 && payload + 16 <= buffer.length) {
      delays.push(buffer.readUIntLE(payload + 12, 3));
    }
    offset = payload + size + (size % 2);
  }
  return delays;
}

/** Total animation duration in milliseconds. */
export function webpAnimationDuration(buffer: Buffer): number {
  return webpFrameDelays(buffer).reduce((total, ms) => total + ms, 0);
}

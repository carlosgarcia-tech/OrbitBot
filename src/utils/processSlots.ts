/**
 * processSlots.ts
 *
 * The single concurrency limit for externally spawned work.
 *
 * Downloads and sticker encoding both spawn ffmpeg/img2webp; when each kept
 * its own limiter, two long encodings could run alongside two downloads and
 * saturate a basic VPS or a phone running Termux. Import this instance
 * instead of creating another `Semaphore`, so the limit is really global.
 *
 * @author **Carlos G**
 */

import { Semaphore } from './Semaphore.js';

/** At most two external processes run at once across the whole process. */
export const processSlots = new Semaphore(2);

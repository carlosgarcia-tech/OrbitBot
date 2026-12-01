/**
 * animatedStickerFitter.ts
 *
 * Picks the best animated-sticker quality that fits a byte budget without
 * touching the filesystem or spawning a process. The caller supplies the
 * encoder, so the search can be tested without ffmpeg and reused by any
 * future encoder.
 *
 * The ladder is ordered from heaviest to lightest. A binary search finds the
 * heaviest rung in that order that fits, which keeps the number of
 * full-length encodes at five even though the main ladder has sixteen rungs.
 * Spare bytes then buy WebP quality with a few more encodes. Clips up to 20s
 * search a ladder that never blurs and may use five of those encodes; clips
 * over 30s search a shorter ladder fixed at 8 fps that favours clean frames.
 * Only when even the lightest rung is too big does the clip get shortened,
 * as a last resort.
 *
 * shortcut: real rung weights vary with content, so the search can skip a
 * rung that would also fit; upgrade to a measured order if that matters.
 *
 * In the main ladder (21–30s) frame rate is spent before resolution: the first rungs
 * keep 320px and 15–20 fps, because a fluid clip reads better on a phone than
 * a sharp one that stutters. Resolution and quality only drop once the byte
 * budget leaves no other choice.
 *
 * @author **Carlos G**
 */

/** Denoise strength for a rung; stronger blurs more detail to save bytes. */
export type Denoise = 'light' | 'strong';

/** ffmpeg filters for each denoise strength. */
export const DENOISE_FILTERS = {
  light: 'hqdn3d=3:2:4:3',
  strong: 'hqdn3d=8:6:12:9,gblur=sigma=0.5',
} as const;

/** One quality step: canvas side, frame rate, WebP quality and denoise. */
export interface StickerProfile {
  size: number;
  fps: number;
  quality: number;
  denoise: Denoise;
}

/** Ordered from heaviest to lightest. */
export const STICKER_LADDER: readonly StickerProfile[] = [
  { size: 320, fps: 20, quality: 55, denoise: 'light' },
  { size: 320, fps: 15, quality: 40, denoise: 'light' },
  { size: 320, fps: 20, quality: 35, denoise: 'light' },
  { size: 320, fps: 15, quality: 20, denoise: 'light' },
  { size: 320, fps: 15, quality: 5, denoise: 'strong' },
  { size: 256, fps: 15, quality: 10, denoise: 'strong' },
  { size: 256, fps: 12, quality: 10, denoise: 'strong' },
  { size: 224, fps: 12, quality: 8, denoise: 'strong' },
  { size: 224, fps: 12, quality: 3, denoise: 'strong' },
  { size: 192, fps: 12, quality: 3, denoise: 'strong' },
  { size: 192, fps: 10, quality: 3, denoise: 'strong' },
  { size: 160, fps: 10, quality: 5, denoise: 'strong' },
  { size: 160, fps: 10, quality: 2, denoise: 'strong' },
  { size: 160, fps: 8, quality: 3, denoise: 'strong' },
  { size: 128, fps: 8, quality: 3, denoise: 'strong' },
  { size: 128, fps: 8, quality: 0, denoise: 'strong' },
];

/** Clips up to this length use `SHORT_CLIP_LADDER`. */
export const SHORT_CLIP_SECONDS = 20;

/**
 * Ladder for short clips, ordered from heaviest to lightest.
 *
 * There are bytes to spare here, so no rung blurs the picture: only the light
 * denoise is used, and the canvas shrinks a little before quality collapses.
 * The last rungs are the strong-denoise fallback for very busy footage.
 */
export const SHORT_CLIP_LADDER: readonly StickerProfile[] = [
  { size: 320, fps: 20, quality: 65, denoise: 'light' },
  { size: 320, fps: 15, quality: 65, denoise: 'light' },
  { size: 320, fps: 15, quality: 45, denoise: 'light' },
  { size: 288, fps: 15, quality: 38, denoise: 'light' },
  { size: 288, fps: 15, quality: 26, denoise: 'light' },
  { size: 256, fps: 15, quality: 28, denoise: 'light' },
  { size: 256, fps: 15, quality: 18, denoise: 'light' },
  { size: 256, fps: 15, quality: 10, denoise: 'light' },
  { size: 256, fps: 15, quality: 4, denoise: 'light' },
  { size: 256, fps: 12, quality: 4, denoise: 'light' },
  ...STICKER_LADDER.slice(8),
];

/** Clips longer than this use `LONG_CLIP_LADDER`. */
export const LONG_CLIP_SECONDS = 30;

/**
 * Ladder for long clips, ordered from heaviest to lightest.
 *
 * The bytes per second are so scarce here that fewer, cleaner frames look
 * better than more frames full of blocks, so every rung runs at 8 fps and
 * the budget goes to quality first.
 */
export const LONG_CLIP_LADDER: readonly StickerProfile[] = [
  { size: 256, fps: 8, quality: 30, denoise: 'strong' },
  { size: 224, fps: 8, quality: 25, denoise: 'strong' },
  { size: 192, fps: 8, quality: 22, denoise: 'strong' },
  { size: 160, fps: 8, quality: 22, denoise: 'strong' },
  { size: 160, fps: 8, quality: 15, denoise: 'strong' },
  { size: 160, fps: 8, quality: 9, denoise: 'strong' },
  { size: 160, fps: 8, quality: 3, denoise: 'strong' },
  { size: 128, fps: 8, quality: 3, denoise: 'strong' },
  { size: 128, fps: 8, quality: 0, denoise: 'strong' },
];

/**
 * Ladder for HD stickers (at most ten seconds), ordered from heaviest to
 * lightest.
 *
 * Holds 15 fps for ordinary footage and spends what is left on canvas size and
 * quality: big canvases for very short clips, 272-288px close to ten seconds.
 * Lower frame rates and strong denoise are only the fallback for very busy
 * footage.
 */
export const HD_LADDER: readonly StickerProfile[] = [
  { size: 512, fps: 20, quality: 80, denoise: 'light' },
  { size: 512, fps: 15, quality: 80, denoise: 'light' },
  { size: 448, fps: 15, quality: 76, denoise: 'light' },
  { size: 384, fps: 15, quality: 76, denoise: 'light' },
  { size: 320, fps: 15, quality: 76, denoise: 'light' },
  { size: 288, fps: 15, quality: 60, denoise: 'light' },
  { size: 288, fps: 15, quality: 45, denoise: 'light' },
  { size: 272, fps: 15, quality: 30, denoise: 'light' },
  { size: 256, fps: 15, quality: 28, denoise: 'light' },
  { size: 256, fps: 15, quality: 18, denoise: 'light' },
  { size: 256, fps: 15, quality: 10, denoise: 'light' },
  { size: 256, fps: 15, quality: 4, denoise: 'light' },
  { size: 256, fps: 12, quality: 4, denoise: 'light' },
  { size: 224, fps: 12, quality: 3, denoise: 'light' },
  { size: 224, fps: 10, quality: 3, denoise: 'light' },
  { size: 192, fps: 10, quality: 3, denoise: 'light' },
  ...STICKER_LADDER.slice(10),
];

/**
 * Encodes the clip at one rung.
 *
 * @param profile Quality to use.
 * @param seconds Length to encode; shorter than the source when shortening.
 * @returns The encoded webp buffer.
 */
export type EncodeSticker = (profile: StickerProfile, seconds: number) => Promise<Buffer>;

/** Result of a successful fit. */
export interface FittedSticker {
  /** Encoded webp, already within the byte budget. */
  sticker: Buffer;
  /** Rung that produced it. */
  profile: StickerProfile;
  /** WebP quality actually used; above the rung's when spare bytes allowed. */
  quality: number;
  /** Length actually encoded; below the requested length only when shortened. */
  seconds: number;
}

/** Shortened stickers never drop below two seconds unless the source is shorter. */
const MIN_SECONDS = 2;
/** Shortening asks for a little less than the linear estimate, to avoid a retry. */
const SHORTEN_MARGIN = 0.9;
/** At most three shortening encodes after the full-length attempts. */
const MAX_SHORTEN_ATTEMPTS = 3;
/** Ladder to search and how to spend what it leaves free. */
export interface FitPlan {
  ladder: readonly StickerProfile[];
  fill: FillPlan;
}

/** How hard the leftover bytes are chased after the ladder search. */
interface FillPlan {
  /** A sticker using this share of the budget is not worth another encode. */
  target: number;
  /** Quality increments tried, largest first: one extra encode each at most. */
  steps: readonly number[];
}
const DEFAULT_FILL: FillPlan = { target: 0.95, steps: [8, 4, 2] };
/** Short clips encode fast, so they can afford to use almost every byte. */
const SHORT_CLIP_FILL: FillPlan = { target: 0.97, steps: [16, 8, 4, 2, 1] };
/** Above this WebP quality the bytes grow much faster than the picture improves. */
const MAX_QUALITY = 95;
/** Plan for `!saudiohd`: quality first, whatever the extra encodes cost. */
export const HD_PLAN: FitPlan = {
  ladder: HD_LADDER,
  fill: { target: 0.98, steps: [16, 8, 4, 2, 1] },
};

/**
 * Per-frame delays in ms that add up to exactly `totalMs`.
 *
 * Repeating the rounded frame duration drifts (333 ms at 3 fps gives
 * 59.94 s for a minute), so each delay is the difference between rounded
 * frame end times. The last frame always ends at `totalMs`. Short clips can
 * yield a zero delay for an extra frame; callers must drop those frames.
 *
 * @param count Number of frames.
 * @param fps Frames per second used to extract them.
 * @param totalMs Exact animation length in milliseconds.
 * @returns One delay per frame, in order.
 */
export function frameDurations(count: number, fps: number, totalMs: number): number[] {
  const ends = Array.from({ length: count }, (_, index) =>
    Math.min(Math.round(((index + 1) * 1000) / fps), totalMs),
  );
  if (count > 0) ends[count - 1] = totalMs;
  return ends.map((end, index) => end - (ends[index - 1] ?? 0));
}

/**
 * Finds the best rung that fits `maxBytes`, shortening only as a last resort.
 *
 * @param encode Encoder for one rung; its result is measured, not trusted.
 * @param seconds Full length to try first.
 * @param maxBytes Byte budget for the sticker.
 * @param plan Ladder and fill effort; chosen from the length when omitted.
 * @returns The encoded sticker with the rung and length that produced it.
 * @throws `AUDIO_STICKER_TOO_BIG` when no rung fits and shortening cannot
 *   fit it either, or would have to lengthen a sub-two-second clip.
 */
export async function fitAnimatedSticker(
  encode: EncodeSticker,
  seconds: number,
  maxBytes: number,
  plan: FitPlan = planFor(seconds),
): Promise<FittedSticker> {
  const { ladder, fill } = plan;
  const encoded = new Map<string, Buffer>();
  const encodeAt = async (index: number, length: number): Promise<Buffer> => {
    const key = `${index}:${length}`;
    const existing = encoded.get(key);
    if (existing) return existing;
    const buffer = await encode(ladderProfile(ladder, index), length);
    encoded.set(key, buffer);
    return buffer;
  };

  let low = 0;
  let high = ladder.length - 1;
  let fittingIndex = -1;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const buffer = await encodeAt(middle, seconds);
    if (buffer.length <= maxBytes) {
      fittingIndex = middle;
      high = middle - 1;
    } else {
      low = middle + 1;
    }
  }

  if (fittingIndex >= 0) {
    const profile = ladderProfile(ladder, fittingIndex);
    const sticker = await encodeAt(fittingIndex, seconds);
    const fitted = { sticker, profile, quality: profile.quality, seconds };
    return await raiseQuality(encode, fitted, maxBytes, fill);
  }

  return await shortenUntilItFits(ladder, encodeAt, seconds, maxBytes);
}

/**
 * Ladder and fill effort suited to a clip length.
 *
 * @param seconds Requested animation length.
 * @returns The ladder to search and how to spend what it leaves free.
 */
function planFor(seconds: number): FitPlan {
  if (seconds <= SHORT_CLIP_SECONDS) return { ladder: SHORT_CLIP_LADDER, fill: SHORT_CLIP_FILL };
  if (seconds <= LONG_CLIP_SECONDS) return { ladder: STICKER_LADDER, fill: DEFAULT_FILL };
  return { ladder: LONG_CLIP_LADDER, fill: DEFAULT_FILL };
}

/**
 * Spends the bytes the chosen rung leaves free on WebP quality.
 *
 * Size, frame rate, denoise and length stay as the rung set them, so this
 * can only sharpen the picture.
 *
 * @param encode Encoder for one profile.
 * @param fitted Result of the ladder search, already within budget.
 * @param maxBytes Byte budget for the sticker.
 * @param fill Target use of the budget and quality increments to try.
 * @returns The highest-quality attempt that fits.
 */
async function raiseQuality(
  encode: EncodeSticker,
  fitted: FittedSticker,
  maxBytes: number,
  fill: FillPlan,
): Promise<FittedSticker> {
  let best = fitted;
  for (const step of fill.steps) {
    if (best.sticker.length >= maxBytes * fill.target) break;
    const quality = Math.min(best.quality + step, MAX_QUALITY);
    if (quality === best.quality) break;
    const sticker = await encode({ ...best.profile, quality }, best.seconds);
    if (sticker.length <= maxBytes) best = { ...best, sticker, quality };
  }
  return best;
}

/**
 * Rung at `index`, narrowed for callers that already validated the index.
 *
 * @param ladder Ladder being searched.
 * @param index Position in that ladder.
 * @returns The profile at that position.
 * @throws When the index is outside the ladder, which would be a bug.
 */
function ladderProfile(ladder: readonly StickerProfile[], index: number): StickerProfile {
  const profile = ladder[index];
  if (!profile) throw new Error(`Sticker ladder is missing rung ${index}`);
  return profile;
}

/**
 * Tries the lightest rung at progressively shorter lengths.
 *
 * @param ladder Ladder whose last rung is used.
 * @param encodeAt Cached encoder, keyed by rung and length.
 * @param seconds Original length.
 * @param maxBytes Byte budget.
 * @returns A sticker that fits.
 * @throws `AUDIO_STICKER_TOO_BIG` when the attempts are exhausted or the
 *   next length would not be shorter (sub-two-second clips).
 */
async function shortenUntilItFits(
  ladder: readonly StickerProfile[],
  encodeAt: (index: number, length: number) => Promise<Buffer>,
  seconds: number,
  maxBytes: number,
): Promise<FittedSticker> {
  const index = ladder.length - 1;
  const profile = ladderProfile(ladder, index);
  let length = seconds;
  let sticker = await encodeAt(index, length);

  for (let attempt = 0; attempt < MAX_SHORTEN_ATTEMPTS; attempt++) {
    if (sticker.length <= maxBytes) {
      return { sticker, profile, quality: profile.quality, seconds: length };
    }
    const estimated =
      sticker.length > 0 ? Math.floor((length * maxBytes * SHORTEN_MARGIN) / sticker.length) : 0;
    // Never turn a short clip into a longer one: min(2, seconds).
    const next = Math.max(Math.min(MIN_SECONDS, seconds), estimated);
    if (next >= length) break;
    length = next;
    sticker = await encodeAt(index, length);
  }

  if (sticker.length <= maxBytes)
    return { sticker, profile, quality: profile.quality, seconds: length };
  throw new Error('AUDIO_STICKER_TOO_BIG');
}

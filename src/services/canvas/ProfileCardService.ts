/**
 * ProfileCardService.ts
 *
 * Renders `!profile` as a Hawaii driver's license built on the bundled
 * `plantillaProfile.jpeg` template. The user's real avatar and economy data are
 * painted in, while the licence filler (UUID, dates, physical attributes and
 * address) comes from {@link buildLicenseData}, so every render of the same user
 * stays consistent.
 *
 * Output is JPEG: it encodes in ~25 ms instead of ~350 ms for PNG and produces
 * a ~190 KB upload instead of ~1.2 MB, which also speeds up WhatsApp sending.
 *
 * @author **Carlos G**
 */

import type { SKRSContext2D } from '@napi-rs/canvas';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { findAssetFile } from '../../utils/assetHelper.js';
import { buildLicenseData, type LicenseData } from './LicenseData.js';
import './canvasFonts.js';

const TEMPLATE_ASSET = 'plantillaProfile.jpeg';
const CARD_WIDTH = 1248;
const CARD_HEIGHT = 830;
const VALUE_COLOR = '#e6eef6';
const MUTED_COLOR = '#bfd3e2';
/** JPEG keeps the license card small; PNG encoding alone cost ~330 ms. */
const OUTPUT_QUALITY = 90;
/** Avatars are reused between renders; downloading them again is the slow part. */
const AVATAR_CACHE_TTL_MS = 10 * 60_000;
const AVATAR_CACHE_MAX = 64;

type LoadedImage = Awaited<ReturnType<typeof loadImage>>;
interface CachedAvatar {
  image: LoadedImage | null;
  expiresAt: number;
}

const avatarCache = new Map<string, CachedAvatar>();
let templatePromise: Promise<LoadedImage> | undefined;

export interface ProfileCardOptions {
  avatarUrl: string;
  username: string;
  /** WhatsApp username, without the leading `@`. */
  handle?: string;
  /** Phone number already normalised to digits. */
  phone?: string;
  discriminator: string | number;
  money: number;
  xp: number;
  requiredXp?: number;
  level: number;
  levelProgress?: number;
  role?: string;
  accentColor?: string;
  /** Stable identity used to seed the license filler, usually the JID. */
  userId?: string;
  /** Shown when the real avatar cannot be downloaded (expired or blocked URL). */
  fallbackAvatarUrl?: string;
  /** Override the issue date, mostly for tests. Defaults to now. */
  issuedAt?: number;
}

interface Segment {
  x0: number;
  x1: number;
}

interface Line {
  x: number;
  y: number;
  w: number;
}

const PHOTO = { x: 62, y: 73, w: 338, h: 418, radius: 14 };
const NUMBER_LINE: Line = { x: 638, y: 227, w: 361 };
const DOB_SEGMENTS: Segment[] = [
  { x0: 558, x1: 602 },
  { x0: 636, x1: 679 },
  { x0: 712, x1: 799 },
];
const EXP_SEGMENTS: Segment[] = [
  { x0: 924, x1: 968 },
  { x0: 1001, x1: 1045 },
  { x0: 1079, x1: 1166 },
];
const PHYSICAL_FIELDS: Array<{ key: keyof LicenseData; segment: Segment }> = [
  { key: 'ht', segment: { x0: 460, x1: 518 } },
  { key: 'wt', segment: { x0: 587, x1: 644 } },
  { key: 'hair', segment: { x0: 715, x1: 773 } },
  { key: 'eyes', segment: { x0: 842, x1: 900 } },
  { key: 'sex', segment: { x0: 965, x1: 1023 } },
  { key: 'cty', segment: { x0: 1076, x1: 1135 } },
];
const ISSUE_SEGMENTS: Segment[] = [
  { x0: 462, x1: 494 },
  { x0: 521, x1: 554 },
  { x0: 580, x1: 646 },
];
const CLASS_SEGMENT: Segment = { x0: 703, x1: 761 };
const RESTR_SEGMENT: Segment = { x0: 841, x1: 900 };
const ENDORSE_SEGMENT: Segment = { x0: 1005, x1: 1069 };
const SIGNATURE_LINE: Line = { x: 654, y: 624, w: 307 };
const NAME_LINE: Line = { x: 147, y: 680, w: 279 };
const ADDRESS_LINE: Line = { x: 206, y: 734, w: 214 };
const CITY_LINE: Line = { x: 246, y: 787, w: 174 };
const LVL_SEGMENT: Segment = { x0: 551, x1: 588 };
const XP_SEGMENTS: Segment[] = [
  { x0: 651, x1: 699 },
  { x0: 715, x1: 769 },
];
const PROGRESS_BAR = { x: 512, y: 740, w: 259, h: 6, radius: 3 };
const MONEY_LINE: Line = { x: 604, y: 776, w: 89 };
const ROLE_LINE: Line = { x: 802, y: 774, w: 194 };
const HANDLE_BOX = { x: 1082, baseline: 771, maxWidth: 128 };
/** Base colour of the handle box, used to mask the template placeholder. */
const HANDLE_BACKGROUND = '#121b26';

function roundRect(
  ctx: SKRSContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

/** Shortens text with an ellipsis so it never spills out of its box. */
function fitText(ctx: SKRSContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;

  let trimmed = text;
  while (trimmed.length > 1 && ctx.measureText(`${trimmed}…`).width > maxWidth) {
    trimmed = trimmed.slice(0, -1);
  }
  return `${trimmed}…`;
}

/** WhatsApp CDN URLs can be slow or blocked; never let the card hang on one. */
const REMOTE_IMAGE_TIMEOUT_MS = 6_000;

/** Keeps the avatar cache bounded when many users are rendered. */
function cacheAvatar(url: string, image: LoadedImage | null): void {
  const now = Date.now();
  avatarCache.set(url, { image, expiresAt: now + AVATAR_CACHE_TTL_MS });
  if (avatarCache.size <= AVATAR_CACHE_MAX) return;

  for (const [key, entry] of avatarCache) {
    if (entry.expiresAt <= now) avatarCache.delete(key);
  }
  while (avatarCache.size > AVATAR_CACHE_MAX) {
    const oldest = avatarCache.keys().next().value;
    if (oldest === undefined) break;
    avatarCache.delete(oldest);
  }
}

async function safeLoadImage(src: string): Promise<LoadedImage | null> {
  try {
    if (!src) return null;
    if (src.startsWith('data:')) {
      const buffer = Buffer.from(src.split(',')[1], 'base64');
      return await loadImage(buffer);
    }

    const cached = avatarCache.get(src);
    if (cached && cached.expiresAt > Date.now()) return cached.image;

    // Download through fetch so a dead CDN link fails fast instead of
    // blocking the command until the socket times out.
    const response = await fetch(src, { signal: AbortSignal.timeout(REMOTE_IMAGE_TIMEOUT_MS) });
    const image = response.ok ? await loadImage(Buffer.from(await response.arrayBuffer())) : null;
    cacheAvatar(src, image);
    return image;
  } catch {
    return null;
  }
}

/**
 * Decodes the bundled template once and reuses it. `loadImage` takes ~20 ms
 * per call and the template never changes at runtime.
 */
function loadTemplate(): Promise<LoadedImage> {
  if (!templatePromise) {
    const buffer = findAssetFile(TEMPLATE_ASSET);
    if (!buffer) return Promise.reject(new Error(`Profile template not found: ${TEMPLATE_ASSET}`));
    templatePromise = loadImage(buffer);
    templatePromise.catch(() => {
      templatePromise = undefined;
    });
  }
  return templatePromise;
}

/** Compact number used by the narrow wallet/XP lines. */
const compactNumber = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 1,
});

/** Money for the narrow wallet line; the template already prints `$`. */
function formatMoney(value: number): string {
  return value >= 1_000_000
    ? compactNumber.format(value)
    : Math.round(value).toLocaleString('en-US');
}

/** Compact XP so both segments fit on the profile panel. */
function formatCompact(value: number): string {
  return compactNumber.format(value);
}

function drawLeft(
  ctx: SKRSContext2D,
  text: string,
  x: number,
  baseline: number,
  font: string,
  maxWidth: number,
  color: string = VALUE_COLOR,
): void {
  ctx.textAlign = 'left';
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.fillText(fitText(ctx, text, maxWidth), x, baseline);
}

function drawCentered(
  ctx: SKRSContext2D,
  text: string,
  segment: Segment,
  baseline: number,
  font: string,
  color: string = VALUE_COLOR,
): void {
  const center = (segment.x0 + segment.x1) / 2;
  ctx.textAlign = 'center';
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.fillText(fitText(ctx, text, segment.x1 - segment.x0), center, baseline);
}

/** Splits DD/MM/YYYY across the three printed segments of the template. */
function drawDate(ctx: SKRSContext2D, value: string, segments: Segment[], baseline: number): void {
  const parts = value.split('/');
  parts.forEach((part, index) => {
    const segment = segments[index];
    if (segment) drawCentered(ctx, part, segment, baseline, 'bold 22px sans-serif');
  });
}

async function drawPhoto(
  ctx: SKRSContext2D,
  avatarUrl: string,
  username: string,
  fallbackAvatarUrl?: string,
): Promise<void> {
  const { x, y, w, h, radius } = PHOTO;
  ctx.save();
  roundRect(ctx, x, y, w, h, radius);
  ctx.clip();

  ctx.fillStyle = '#1b2942';
  ctx.fillRect(x, y, w, h);

  // The URL is fetched when drawing: a picture can disappear between the
  // profile query and the download, so retry with the packaged avatar.
  let avatar = await safeLoadImage(avatarUrl);
  if (!avatar && fallbackAvatarUrl) {
    avatar = await safeLoadImage(fallbackAvatarUrl);
  }
  if (avatar) {
    const scale = Math.max(w / avatar.width, h / avatar.height);
    const drawWidth = avatar.width * scale;
    const drawHeight = avatar.height * scale;
    ctx.drawImage(avatar, x + (w - drawWidth) / 2, y + (h - drawHeight) / 2, drawWidth, drawHeight);
  } else {
    ctx.fillStyle = 'rgba(203,225,245,0.72)';
    ctx.font = 'bold 150px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(username.charAt(0).toUpperCase() || '?', x + w / 2, y + h / 2);
    ctx.textBaseline = 'alphabetic';
  }
  ctx.restore();

  roundRect(ctx, x, y, w, h, radius);
  ctx.strokeStyle = 'rgba(148,197,230,0.35)';
  ctx.lineWidth = 2;
  ctx.stroke();
}

function drawLicenseFields(ctx: SKRSContext2D, license: LicenseData): void {
  drawLeft(ctx, license.number, NUMBER_LINE.x + 4, NUMBER_LINE.y - 7, 'bold 17px sans-serif', 356);

  drawDate(ctx, license.dob, DOB_SEGMENTS, 321);
  drawDate(ctx, license.exp, EXP_SEGMENTS, 321);

  for (const field of PHYSICAL_FIELDS) {
    drawCentered(ctx, license[field.key], field.segment, 418, 'bold 21px sans-serif');
  }

  drawDate(ctx, license.issue, ISSUE_SEGMENTS, 520);
  drawCentered(ctx, license.class, CLASS_SEGMENT, 520, 'bold 20px sans-serif');
  drawCentered(ctx, license.restr, RESTR_SEGMENT, 520, 'bold 20px sans-serif');
  drawCentered(ctx, license.endorse, ENDORSE_SEGMENT, 520, 'bold 20px sans-serif');
}

function drawIdentity(
  ctx: SKRSContext2D,
  license: LicenseData,
  username: string,
  handle?: string,
): void {
  drawLeft(
    ctx,
    username.toUpperCase(),
    NAME_LINE.x + 4,
    NAME_LINE.y - 7,
    'bold 26px sans-serif',
    272,
  );
  drawLeft(
    ctx,
    license.address,
    ADDRESS_LINE.x + 4,
    ADDRESS_LINE.y - 7,
    '17px sans-serif',
    ADDRESS_LINE.w,
    MUTED_COLOR,
  );
  drawLeft(
    ctx,
    license.cityState,
    CITY_LINE.x + 4,
    CITY_LINE.y - 7,
    '18px sans-serif',
    CITY_LINE.w,
    MUTED_COLOR,
  );
  drawLeft(
    ctx,
    username,
    SIGNATURE_LINE.x + 6,
    SIGNATURE_LINE.y - 7,
    'italic 27px sans-serif',
    296,
    '#cfe0ee',
  );

  // Cover the template's "@USERNAME" placeholder before printing the real one.
  ctx.save();
  roundRect(ctx, HANDLE_BOX.x - 14, 747, HANDLE_BOX.maxWidth + 22, 34, 6);
  ctx.fillStyle = HANDLE_BACKGROUND;
  ctx.fill();
  ctx.restore();

  drawLeft(
    ctx,
    `@${(handle ?? username).replace(/^@/, '').replace(/\s+/g, '')}`,
    HANDLE_BOX.x,
    HANDLE_BOX.baseline,
    'bold 18px sans-serif',
    HANDLE_BOX.maxWidth,
    MUTED_COLOR,
  );
}

function drawProfilePanel(ctx: SKRSContext2D, opts: ProfileCardOptions, accent: string): void {
  drawCentered(ctx, String(opts.level), LVL_SEGMENT, 725, 'bold 19px sans-serif');
  drawCentered(ctx, formatCompact(opts.xp), XP_SEGMENTS[0], 725, 'bold 18px sans-serif');
  drawCentered(
    ctx,
    formatCompact(opts.requiredXp ?? 0),
    XP_SEGMENTS[1],
    725,
    'bold 18px sans-serif',
  );

  const progress = Math.min(Math.max(opts.levelProgress ?? 0, 0), 100) / 100;
  if (progress > 0) {
    roundRect(
      ctx,
      PROGRESS_BAR.x,
      PROGRESS_BAR.y,
      Math.max(PROGRESS_BAR.w * progress, PROGRESS_BAR.h),
      PROGRESS_BAR.h,
      PROGRESS_BAR.radius,
    );
    ctx.fillStyle = accent;
    ctx.fill();
  }

  drawLeft(
    ctx,
    formatMoney(opts.money),
    MONEY_LINE.x + 2,
    MONEY_LINE.y - 7,
    'bold 16px sans-serif',
    MONEY_LINE.w - 2,
    '#f4d58d',
  );
  drawLeft(
    ctx,
    (opts.role ?? 'novice').toUpperCase(),
    ROLE_LINE.x + 4,
    ROLE_LINE.y - 7,
    '17px sans-serif',
    ROLE_LINE.w - 6,
    MUTED_COLOR,
  );
}

export class ProfileCardService {
  static async generate(opts: ProfileCardOptions): Promise<Buffer> {
    const template = await loadTemplate();
    const canvas = createCanvas(CARD_WIDTH, CARD_HEIGHT);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(template, 0, 0, CARD_WIDTH, CARD_HEIGHT);

    const accent = opts.accentColor ?? '#38BDF8';
    const license = buildLicenseData({
      seed: opts.userId ?? `user:${opts.discriminator}`,
      phone: opts.phone,
      issuedAt: opts.issuedAt,
    });

    await drawPhoto(ctx, opts.avatarUrl, opts.username, opts.fallbackAvatarUrl);
    drawLicenseFields(ctx, license);
    drawIdentity(ctx, license, opts.username, opts.handle);
    drawProfilePanel(ctx, opts, accent);

    return canvas.toBuffer('image/jpeg', OUTPUT_QUALITY);
  }
}

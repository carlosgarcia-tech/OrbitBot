/**
 * ProfileCardService.ts
 *
 * Renders `!profile` as a phone screen: a framed device with a status bar, the
 * user's avatar, identity (name, WhatsApp username and phone), a role pill and
 * the economy/progression tiles. Everything is drawn with `@napi-rs/canvas`, so
 * no external asset is required beyond the avatar.
 *
 * @author **Carlos G**
 */

import { PALETTE } from '../../utils/cli.js';
import type { Canvas, SKRSContext2D } from '@napi-rs/canvas';
import { createCanvas, GlobalFonts, loadImage } from '@napi-rs/canvas';

/**
 * `@napi-rs/canvas` resolves the generic `sans-serif` to a decorative face on
 * some Linux font setups. Point it at a real UI family when one is installed;
 * the Docker image ships Noto Sans.
 */
for (const family of ['Noto Sans', 'DejaVu Sans', 'Roboto', 'Liberation Sans']) {
  if (GlobalFonts.has(family)) {
    GlobalFonts.setAlias(family, 'sans-serif');
    break;
  }
}

export interface ProfileCardOptions {
  avatarUrl: string;
  backgroundUrl?: string;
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
}

/** Formats money for the compact wallet tile. */
function formatK(n: number): string {
  if (n >= 1_000_000) return `$${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `$${(n / 1_000).toFixed(1)}K`;
  return `$${n}`;
}

/** Formats large counters for the XP/level tiles. */
function formatNum(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return `${n}`;
}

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

/** Shortens a text with an ellipsis so it never spills out of its box. */
function fitText(ctx: SKRSContext2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;

  let trimmed = text;
  while (trimmed.length > 1 && ctx.measureText(`${trimmed}…`).width > maxWidth) {
    trimmed = trimmed.slice(0, -1);
  }
  return `${trimmed}…`;
}

async function safeLoadImage(src: string) {
  try {
    if (!src) return null;
    if (src.startsWith('data:')) {
      const base64Data = src.split(',')[1];
      const buffer = Buffer.from(base64Data, 'base64');
      return await loadImage(buffer);
    }
    return await loadImage(src);
  } catch {
    return null;
  }
}

/** Rounded tag used for the role, e.g. VETERAN. */
function drawPill(
  ctx: SKRSContext2D,
  text: string,
  centerX: number,
  centerY: number,
  accent: string,
): void {
  ctx.font = 'bold 17px sans-serif';
  const width = Math.min(ctx.measureText(text).width + 40, 260);
  const height = 38;
  const x = centerX - width / 2;
  const y = centerY - height / 2;

  roundRect(ctx, x, y, width, height, height / 2);
  ctx.fillStyle = `${accent}22`;
  ctx.fill();
  ctx.strokeStyle = `${accent}77`;
  ctx.lineWidth = 1.5;
  ctx.stroke();

  ctx.fillStyle = accent;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(fitText(ctx, text, width - 28), centerX, centerY + 1);
  ctx.textBaseline = 'alphabetic';
}

/** One of the three rounded stat tiles under the identity block. */
function drawStatTile(
  ctx: SKRSContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  label: string,
  value: string,
  accent: string,
): void {
  roundRect(ctx, x, y, w, h, 22);
  ctx.fillStyle = 'rgba(255,255,255,0.05)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.textAlign = 'center';
  ctx.font = '13px sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.42)';
  ctx.fillText(label, x + w / 2, y + 34);

  ctx.font = 'bold 28px sans-serif';
  ctx.fillStyle = accent;
  ctx.fillText(fitText(ctx, value, w - 22), x + w / 2, y + 74);
}

/** A label/value row in the account section. */
function drawRow(
  ctx: SKRSContext2D,
  x: number,
  y: number,
  w: number,
  label: string,
  value: string,
): void {
  ctx.textAlign = 'left';
  ctx.font = '17px sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.42)';
  ctx.fillText(label, x, y);

  ctx.textAlign = 'right';
  ctx.font = 'bold 18px sans-serif';
  ctx.fillStyle = 'rgba(255,255,255,0.9)';
  ctx.fillText(fitText(ctx, value, w * 0.6), x + w, y);
}

export class ProfileCardService {
  static async generate(opts: ProfileCardOptions): Promise<Buffer> {
    const W = 720;
    const H = 1280;
    const accent = opts.accentColor ?? PALETTE.star;
    const progress = Math.min(Math.max(opts.levelProgress ?? 0, 0), 100) / 100;

    const canvas: Canvas = createCanvas(W, H);
    const ctx = canvas.getContext('2d');

    // Deep-space backdrop with two soft accent glows.
    const backdrop = ctx.createLinearGradient(0, 0, W, H);
    backdrop.addColorStop(0, '#05050b');
    backdrop.addColorStop(1, '#141225');
    ctx.fillStyle = backdrop;
    ctx.fillRect(0, 0, W, H);

    for (const glow of [
      { x: 90, y: 110, r: 260, color: '#818CF8' },
      { x: 650, y: 1180, r: 300, color: '#22D3EE' },
    ]) {
      const radial = ctx.createRadialGradient(glow.x, glow.y, 0, glow.x, glow.y, glow.r);
      radial.addColorStop(0, `${glow.color}22`);
      radial.addColorStop(1, `${glow.color}00`);
      ctx.fillStyle = radial;
      ctx.fillRect(0, 0, W, H);
    }

    // Phone shell.
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.55)';
    ctx.shadowBlur = 46;
    ctx.shadowOffsetY = 18;
    roundRect(ctx, 32, 28, W - 64, H - 56, 64);
    ctx.fillStyle = '#0a0a12';
    ctx.fill();
    ctx.restore();

    roundRect(ctx, 32, 28, W - 64, H - 56, 64);
    ctx.strokeStyle = 'rgba(255,255,255,0.1)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Screen.
    const sx = 52;
    const sy = 48;
    const sw = W - 104;
    const sh = H - 96;
    const screenBottom = sy + sh;
    const innerWidth = sw - 56;

    ctx.save();
    roundRect(ctx, sx, sy, sw, sh, 52);
    ctx.clip();

    const screenGradient = ctx.createLinearGradient(sx, sy, sx, screenBottom);
    screenGradient.addColorStop(0, '#141222');
    screenGradient.addColorStop(1, '#0a0a13');
    ctx.fillStyle = screenGradient;
    ctx.fillRect(sx, sy, sw, sh);

    // Cover banner behind the avatar.
    const cover = ctx.createLinearGradient(sx, sy, sx + sw, sy + 340);
    cover.addColorStop(0, `${accent}55`);
    cover.addColorStop(0.55, '#818CF833');
    cover.addColorStop(1, '#22D3EE11');
    ctx.fillStyle = cover;
    ctx.fillRect(sx, sy, sw, 340);

    for (const ring of [
      { x: sx + sw - 90, y: sy + 70, r: 110 },
      { x: sx + 80, y: sy + 230, r: 70 },
    ]) {
      ctx.beginPath();
      ctx.arc(ring.x, ring.y, ring.r, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // Status bar.
    ctx.textAlign = 'left';
    ctx.font = 'bold 17px sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    ctx.fillText('orbitOS', sx + 32, sy + 42);

    ctx.textAlign = 'right';
    ctx.font = '15px sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    ctx.fillText('5G   100%', sx + sw - 32, sy + 42);

    // Signal bars, drawn as shapes so they never depend on font coverage.
    for (let i = 0; i < 4; i++) {
      const barHeight = 4 + i * 3;
      roundRect(ctx, sx + sw - 150 + i * 7, sy + 38 - barHeight, 4, barHeight, 1.5);
      ctx.fillStyle = 'rgba(255,255,255,0.7)';
      ctx.fill();
    }

    // Avatar.
    const avatarSize = 176;
    const centerX = W / 2;
    const avatarY = sy + 300;
    const avatarRadius = avatarSize / 2;

    ctx.beginPath();
    ctx.arc(centerX, avatarY, avatarRadius + 7, 0, Math.PI * 2);
    ctx.fillStyle = accent;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(centerX, avatarY, avatarRadius + 2, 0, Math.PI * 2);
    ctx.fillStyle = '#0a0a13';
    ctx.fill();

    ctx.save();
    ctx.beginPath();
    ctx.arc(centerX, avatarY, avatarRadius, 0, Math.PI * 2);
    ctx.clip();

    const avatarImg = await safeLoadImage(opts.avatarUrl);
    if (avatarImg) {
      ctx.drawImage(
        avatarImg,
        centerX - avatarRadius,
        avatarY - avatarRadius,
        avatarSize,
        avatarSize,
      );
    } else {
      ctx.fillStyle = '#232338';
      ctx.fillRect(centerX - avatarRadius, avatarY - avatarRadius, avatarSize, avatarSize);
      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 62px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(opts.username.charAt(0).toUpperCase() || '?', centerX, avatarY);
      ctx.textBaseline = 'alphabetic';
    }
    ctx.restore();

    // Online dot.
    ctx.beginPath();
    ctx.arc(centerX + avatarRadius - 14, avatarY + avatarRadius - 20, 15, 0, Math.PI * 2);
    ctx.fillStyle = '#22C55E';
    ctx.fill();
    ctx.strokeStyle = '#0a0a13';
    ctx.lineWidth = 4;
    ctx.stroke();

    // Identity.
    const nameY = avatarY + avatarRadius + 58;
    ctx.textAlign = 'center';
    ctx.font = 'bold 42px sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(fitText(ctx, opts.username, innerWidth), centerX, nameY);

    ctx.font = 'bold 21px sans-serif';
    ctx.fillStyle = accent;
    ctx.fillText(
      fitText(ctx, opts.handle ? `@${opts.handle}` : `#${opts.discriminator}`, innerWidth),
      centerX,
      nameY + 38,
    );

    if (opts.phone) {
      ctx.font = '18px sans-serif';
      ctx.fillStyle = 'rgba(255,255,255,0.45)';
      ctx.fillText(`+${opts.phone}`, centerX, nameY + 70);
    }

    const pillY = nameY + (opts.phone ? 108 : 86);
    drawPill(ctx, (opts.role ?? 'novice').toUpperCase(), centerX, pillY, accent);

    // Stat tiles.
    const tileTop = pillY + 54;
    const tileWidth = 170;
    const tileGap = 17;
    const tilesX = (W - (tileWidth * 3 + tileGap * 2)) / 2;
    drawStatTile(ctx, tilesX, tileTop, tileWidth, 112, 'DINERO', formatK(opts.money), accent);
    drawStatTile(
      ctx,
      tilesX + tileWidth + tileGap,
      tileTop,
      tileWidth,
      112,
      'NIVEL',
      formatNum(opts.level),
      accent,
    );
    drawStatTile(
      ctx,
      tilesX + (tileWidth + tileGap) * 2,
      tileTop,
      tileWidth,
      112,
      'XP',
      formatNum(opts.xp),
      accent,
    );

    // Level progress.
    const barTop = tileTop + 164;
    const barX = (W - (tileWidth * 3 + tileGap * 2)) / 2;
    const barWidth = tileWidth * 3 + tileGap * 2;

    ctx.textAlign = 'left';
    ctx.font = 'bold 13px sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.42)';
    ctx.fillText('PROGRESO DE NIVEL', barX, barTop);

    ctx.textAlign = 'right';
    ctx.fillStyle = accent;
    ctx.fillText(`${Math.round(progress * 100)}%`, barX + barWidth, barTop);

    roundRect(ctx, barX, barTop + 14, barWidth, 14, 7);
    ctx.fillStyle = 'rgba(255,255,255,0.09)';
    ctx.fill();

    if (progress > 0) {
      const barGradient = ctx.createLinearGradient(barX, 0, barX + barWidth * progress, 0);
      barGradient.addColorStop(0, `${accent}aa`);
      barGradient.addColorStop(1, accent);
      roundRect(ctx, barX, barTop + 14, Math.max(barWidth * progress, 14), 14, 7);
      ctx.fillStyle = barGradient;
      ctx.fill();
    }

    ctx.textAlign = 'left';
    ctx.font = 'bold 23px sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(`Nivel ${opts.level}`, barX, barTop + 74);

    if (opts.requiredXp !== undefined) {
      ctx.textAlign = 'right';
      ctx.font = '17px sans-serif';
      ctx.fillStyle = 'rgba(255,255,255,0.45)';
      ctx.fillText(
        `${formatNum(opts.xp)} / ${formatNum(opts.requiredXp)} XP`,
        barX + barWidth,
        barTop + 74,
      );
    }

    // Account section.
    const dividerY = barTop + 110;
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(barX, dividerY);
    ctx.lineTo(barX + barWidth, dividerY);
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.font = 'bold 13px sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.fillText('CUENTA', barX, dividerY + 42);

    drawRow(ctx, barX, dividerY + 84, barWidth, 'Rol', opts.role ?? 'novice');
    drawRow(ctx, barX, dividerY + 132, barWidth, 'ID', `#${opts.discriminator}`);
    drawRow(ctx, barX, dividerY + 180, barWidth, 'Estado', 'activo');

    // Footer and home indicator.
    ctx.textAlign = 'center';
    ctx.font = '14px sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.3)';
    ctx.fillText('OrbitBot · Perfil', centerX, screenBottom - 58);

    roundRect(ctx, centerX - 70, screenBottom - 30, 140, 6, 3);
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.fill();

    ctx.restore();

    return canvas.toBuffer('image/png');
  }
}

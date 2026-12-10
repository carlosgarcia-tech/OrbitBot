/**
 * ProfileCardService.test.ts
 *
 * `!profile` is sent as a 1248×830 Hawaii driver's license rendered over the
 * bundled template. These tests pin the size and PNG encoding, prove the
 * renderer works with and without an avatar, and guarantee the same user always
 * gets the same card.
 *
 * @author **Carlos G**
 */

import { describe, expect, it } from 'vitest';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { ProfileCardService } from '@/services/canvas/ProfileCardService.js';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const ISSUED_AT = new Date(2026, 11, 9).getTime();

function avatarDataUrl(): string {
  const canvas = createCanvas(64, 64);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#22D3EE';
  ctx.fillRect(0, 0, 64, 64);
  ctx.fillStyle = '#0F172A';
  ctx.beginPath();
  ctx.arc(32, 24, 12, 0, Math.PI * 2);
  ctx.fill();
  return `data:image/png;base64,${canvas.toBuffer('image/png').toString('base64')}`;
}

describe('ProfileCardService', () => {
  it('renders a license-sized PNG with the avatar and profile data', async () => {
    const buffer = await ProfileCardService.generate({
      avatarUrl: avatarDataUrl(),
      userId: '5215512345678@s.whatsapp.net',
      username: 'Ana',
      handle: 'ana.orbit',
      phone: '5215512345678',
      discriminator: '5678',
      money: 125_000,
      xp: 1_200,
      requiredXp: 2_000,
      level: 12,
      levelProgress: 60,
      role: 'intermediate',
      issuedAt: ISSUED_AT,
    });

    expect(buffer.subarray(0, 8)).toEqual(PNG_SIGNATURE);
    const image = await loadImage(buffer);
    expect(image.width).toBe(1248);
    expect(image.height).toBe(830);
  });

  it('renders without a handle, phone, avatar or required XP', async () => {
    const buffer = await ProfileCardService.generate({
      avatarUrl: '',
      userId: 'user-1',
      username: 'B',
      discriminator: '0001',
      money: 0,
      xp: 0,
      level: 1,
      levelProgress: 0,
      issuedAt: ISSUED_AT,
    });

    expect(buffer.subarray(0, 8)).toEqual(PNG_SIGNATURE);
    const image = await loadImage(buffer);
    expect(image.width).toBe(1248);
    expect(image.height).toBe(830);
  });

  it('uses the packaged avatar when the real one cannot be downloaded', async () => {
    const base = {
      userId: 'user-fallback',
      username: 'Ana',
      handle: 'ana.orbit',
      phone: '5215512345678',
      discriminator: '5678',
      money: 1_000,
      xp: 100,
      requiredXp: 200,
      level: 3,
      levelProgress: 50,
      role: 'novice',
      issuedAt: ISSUED_AT,
    };

    // A dead/expired picture URL must not leave the photo slot empty.
    const withDeadUrl = await ProfileCardService.generate({
      ...base,
      avatarUrl: 'not-a-valid-url',
      fallbackAvatarUrl: avatarDataUrl(),
    });
    const withWorkingUrl = await ProfileCardService.generate({
      ...base,
      avatarUrl: avatarDataUrl(),
    });

    expect(withDeadUrl.subarray(0, 8)).toEqual(PNG_SIGNATURE);
    expect(withDeadUrl.equals(withWorkingUrl)).toBe(true);
  });

  it('renders the same user identically on every call', async () => {
    const options = {
      avatarUrl: '',
      userId: 'user-stable',
      username: 'Ana',
      handle: 'ana.orbit',
      phone: '5215512345678',
      discriminator: '5678',
      money: 4_500,
      xp: 500,
      requiredXp: 1_000,
      level: 7,
      levelProgress: 50,
      role: 'novice',
      issuedAt: ISSUED_AT,
    };

    const first = await ProfileCardService.generate(options);
    const second = await ProfileCardService.generate(options);

    expect(first.equals(second)).toBe(true);
  });
});

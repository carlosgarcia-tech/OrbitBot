/**
 * BalanceCardService.test.ts
 *
 * `!balcard` is sent as a phone-shaped image. These tests pin the size and the
 * JPEG encoding, and prove the renderer tolerates a missing avatar and missing
 * optional identity fields instead of throwing.
 *
 * @author **Carlos G**
 */

import { describe, expect, it } from 'vitest';
import { loadImage } from '@napi-rs/canvas';
import { BalanceCardService } from '@/services/canvas/BalanceCardService.js';

const JPEG_SIGNATURE = Buffer.from([0xff, 0xd8, 0xff]);

describe('BalanceCardService', () => {
  it('renders a phone-sized JPEG with identity and progression', async () => {
    const buffer = await BalanceCardService.generate({
      avatarUrl: '',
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
    });

    expect(buffer.subarray(0, 3)).toEqual(JPEG_SIGNATURE);
    const image = await loadImage(buffer);
    expect(image.width).toBe(720);
    expect(image.height).toBe(1280);
  });

  it('renders without a handle, phone, avatar or required XP', async () => {
    const buffer = await BalanceCardService.generate({
      avatarUrl: '',
      username: 'B',
      discriminator: '0001',
      money: 0,
      xp: 0,
      level: 1,
      levelProgress: 0,
    });

    expect(buffer.subarray(0, 3)).toEqual(JPEG_SIGNATURE);
    const image = await loadImage(buffer);
    expect(image.height).toBe(1280);
  });
});

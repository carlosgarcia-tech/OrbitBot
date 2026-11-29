/**
 * stickerBranding.test.ts
 *
 * The branding must name the bot, its author and repository, show a contact
 * only when configured, and survive the EXIF round trip within the bytes
 * `!saudio` reserves for it.
 */

import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import webp from 'node-webpmux';
import { StickerService } from '@/services/media/StickerService.js';
import { buildStickerBranding } from '@/utils/stickerBranding.js';

const EXIF_RESERVE_BYTES = 2048;

describe('buildStickerBranding', () => {
  it('names the bot, the author and the repository', () => {
    const { packname, author } = buildStickerBranding();

    expect(packname).toContain('‧₊𝑂𝑟𝑏𝑖𝑡𝐵𝑜𝑡');
    expect(author).toContain('𝐂𝐚𝐫𝐥𝐨𝐬 𝐆𝐚𝐫𝐜𝐢𝐚');
    expect(author).toContain('𝐠𝐢𝐭𝐡𝐮𝐛.𝐜𝐨𝐦/𝐜𝐚𝐫𝐥𝐨𝐬𝐠𝐚𝐫𝐜𝐢𝐚-𝐭𝐞𝐜𝐡\n/𝐎𝐫𝐛𝐢𝐭𝐁𝐨𝐭');
    expect(author).toContain('ᴄᴀʀʟᴏꜱɢᴀʀᴄɪᴀ-ᴛᴇᴄʜ.ɢɪᴛʜᴜʙ.ɪᴏ');
  });

  it('shows a contact only when one is configured', () => {
    expect(buildStickerBranding().author).not.toContain('✉');
    expect(buildStickerBranding('   ').author).not.toContain('✉');
    expect(buildStickerBranding(' correo@example.com ').author).toContain('✉ correo@example.com');
  });

  it('round-trips through the EXIF within the reserved bytes', async () => {
    const plain = await sharp({
      create: { width: 64, height: 64, channels: 3, background: '#000000' },
    })
      .webp()
      .toBuffer();
    const branding = buildStickerBranding('x'.repeat(60));

    const branded = await new StickerService().addExif(plain, branding.packname, branding.author);

    const image = new webp.Image();
    await image.load(branded);
    const exif = (image.exif as Buffer).toString('utf8');
    const metadata = JSON.parse(exif.slice(exif.indexOf('{'))) as Record<string, string>;
    expect(metadata['sticker-pack-name']).toBe(branding.packname);
    expect(metadata['sticker-pack-publisher']).toBe(branding.author);
    expect(branded.length - plain.length).toBeLessThan(EXIF_RESERVE_BYTES);
  });
});

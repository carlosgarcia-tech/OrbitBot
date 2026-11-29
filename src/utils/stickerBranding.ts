/**
 * stickerBranding.ts
 *
 * Single source of the pack metadata WhatsApp shows in the sticker info
 * sheet: the pack name is drawn first in white, the publisher below in grey.
 *
 * Lines are centred by WhatsApp, so each one is built symmetrically. Gaps use
 * the ideographic space and empty rows use a braille blank, because ordinary
 * spaces and empty lines tend to be collapsed.
 *
 * Keep the encoded text short: `!saudio` reserves 2,048 bytes for this EXIF.
 *
 * @author **Carlos G**
 */

import { env } from '@/config/env.js';

/** Text embedded in a sticker's EXIF. */
export interface StickerBranding {
  packname: string;
  author: string;
}

/** Wide gap that survives rendering. */
const GAP = '\u3000';
/** Separates two decorated lines with an invisible, non-empty row. */
const ROW_BREAK = '\n\u2800\n';

/**
 * Places `center` between mirrored ornaments.
 *
 * @param center Middle text.
 * @param ornaments Symbols from the outside in, mirrored on the right.
 * @param gap Number of wide spaces between neighbours.
 * @returns One centred line.
 */
function framed(center: string, ornaments: string[], gap: number): string {
  const space = GAP.repeat(gap);
  return [...ornaments, center, ...[...ornaments].reverse()].join(space);
}

/**
 * Builds the OrbitBot pack name and publisher.
 *
 * @param contact Optional contact line shown to everyone who opens the sticker.
 * @returns The two EXIF fields.
 */
export function buildStickerBranding(contact?: string): StickerBranding {
  const shownContact = contact?.trim();
  const packname = [
    framed('\u{1FA90}', ['｡', '˚'], 3),
    framed('𝗼𝗿𝗯𝗶𝘁 𝗯𝗼𝘁', ['✦'], 4),
    framed('˚₊· ☾ ·₊˚', ['·'], 3),
  ];
  const author = [
    framed('✧', ['⊹'], 4),
    'ʙʏ ᴄᴀʀʟᴏꜱ ɢᴀʀᴄɪᴀ',
    'github.com/carlosgarcia-tech\n/OrbitBot',
    ...(shownContact ? [`✉ ${shownContact}`] : []),
    framed('✦ · ☄︎ · ✦', ['˚'], 2),
  ];
  return { packname: packname.join(ROW_BREAK), author: author.join(ROW_BREAK) };
}

/** Metadata stamped on every sticker the bot creates. */
export const STICKER_BRANDING: Readonly<StickerBranding> = buildStickerBranding(
  env.STICKER_CONTACT,
);

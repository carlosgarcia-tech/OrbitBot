/**
 * devCard.test.ts
 *
 * The creator card used to be composited with sharp. It now renders the SVG
 * overlay with resvg and composites it with @napi-rs/canvas, both available on
 * Termux/arm64. This test guards the output format and dimensions.
 *
 * @author **Carlos G**
 */

import { describe, expect, it } from 'vitest';
import { buildDevCard, type DevProfile } from '@/utils/devCard.js';
import { dimensions } from '../helpers/image.js';

const PROFILE: DevProfile = {
  name: 'Carlos G',
  role: 'Developer',
  subtitle: 'OrbitBot',
  github: 'carlosgarcia-tech',
  instagram: 'carlosgarcia',
  tiktok: 'carlosgarcia',
  youtube: 'carlosgarcia',
  whatsapp: '+52 951 652 6675',
};

describe('buildDevCard', () => {
  it('renders the artwork as a JPEG with its real dimensions', async () => {
    const card = await buildDevCard(PROFILE);

    // JPEG SOI marker: canvas encoded a real image, not a PNG or a raw buffer.
    expect(card.subarray(0, 2).toString('hex')).toBe('ffd8');
    const size = await dimensions(card);
    expect(size.width).toBeGreaterThan(0);
    expect(size.height).toBeGreaterThan(0);
  }, 60_000);
});

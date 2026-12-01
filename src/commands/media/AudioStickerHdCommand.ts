/**
 * AudioStickerHdCommand.ts
 *
 * media command `saudiohd` — sticker with sound at the best picture quality
 * the shared byte budget allows, limited to ten seconds. Longer sources are
 * cut to their first ten seconds.
 *
 * Everything else (accepted media, sending, errors) is `saudio`.
 *
 * @author **Carlos G**
 * @created 2026-11-30
 */

import { AudioStickerCommand } from './AudioStickerCommand.js';
import type { AudioStickerOptions } from '@/services/media/StickerService.js';

/** Command handler for `!saudiohd`. */
export class AudioStickerHdCommand extends AudioStickerCommand {
  override name = 'saudiohd';
  override description = 'Sticker con audio en máxima calidad (hasta 10 s)';
  override aliases = ['sahd', 'saudio-hd'];
  override usage =
    '!saudiohd <responde a un video con audio> | foto/video con !saudiohd respondiendo a un audio. Máximo 10 s';
  /** HD spends more encodes per sticker than `saudio`. */
  override timeout = 180_000;
  override examples = ['!saudiohd'];

  protected override stickerOptions(): Pick<AudioStickerOptions, 'maxSeconds' | 'hd'> {
    return { maxSeconds: 10, hd: true };
  }
}

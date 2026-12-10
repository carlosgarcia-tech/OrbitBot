/**
 * canvasFonts.ts
 *
 * `@napi-rs/canvas` resolves the generic `sans-serif` to a decorative face on
 * some Linux font setups. Point it at a real UI family when one is installed;
 * the Docker image ships Noto Sans. Importing this module applies the alias once
 * for every canvas service.
 *
 * @author **Carlos G**
 */

import { GlobalFonts } from '@napi-rs/canvas';

for (const family of ['Noto Sans', 'DejaVu Sans', 'Roboto', 'Liberation Sans']) {
  if (GlobalFonts.has(family)) {
    GlobalFonts.setAlias(family, 'sans-serif');
    break;
  }
}

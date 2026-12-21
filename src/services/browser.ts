import type { Browser } from 'playwright-core';
import { isCI } from '../config';

// One browser for every run: Camoufox, a Firefox build that spoofs WebGL,
// canvas, fonts and the rest of the hardware fingerprint in C++. GitHub's
// runners have no screen, so CI uses Camoufox's virtual display (Xvfb).
export async function launchBrowser(): Promise<Browser> {
  const headless: boolean | 'virtual' = process.env.DISPLAY
    ? false
    : isCI || process.platform === 'linux'
      ? 'virtual'
      : true;
  console.log(
    '🦊 Camoufox (' +
      (headless === 'virtual'
        ? 'virtual display'
        : headless
          ? 'headless'
          : 'window') +
      ')'
  );
  // camoufox-js is ESM-only; a static import breaks under tsx's CJS loader
  // (`import.meta.resolve`). Dynamic import loads the real ESM package.
  const { Camoufox } = await import('camoufox-js');
  return Camoufox({
    os: 'linux',
    locale: 'es-ES',
    humanize: true,
    disable_coop: true,
    // Intentional: Cloudflare's Turnstile iframe cannot be clicked with COOP on.
    i_know_what_im_doing: true,
    headless,
    window: [1280, 800],
    geoip: false,
  });
}

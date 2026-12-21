import { homedir } from 'os';
import { join } from 'path';
import { Browser, detectBrowserPlatform, install } from '@puppeteer/browsers';

// Last Chrome that cleared WODBuster's Cloudflare check on GitHub's Ubuntu
// runners (16–17 Dec 2026). GitHub's image updates move the preinstalled
// Chrome on their own schedule, so AutoWOD always drives this pinned
// Chrome for Testing build from ~/.cache/puppeteer.
export const CHROME_BUILD_ID = '158.0.8127.88';

export interface ChromeLocation {
  executablePath: string;
}

function chromeCacheDir(): string {
  return join(homedir(), '.cache', 'puppeteer');
}

// Installs the pinned Chrome if it is not already in the cache, then
// returns its executable. Same path on GitHub's runners and on a laptop.
export async function resolveChrome(): Promise<ChromeLocation> {
  const platform = detectBrowserPlatform();
  if (!platform) {
    throw new Error(
      'Could not install Chrome ' +
        CHROME_BUILD_ID +
        ' on this machine (unsupported platform).'
    );
  }
  console.log('🌐 Chrome ' + CHROME_BUILD_ID);
  const installed = await install({
    browser: Browser.CHROME,
    buildId: CHROME_BUILD_ID,
    platform,
    cacheDir: chromeCacheDir(),
    downloadProgressCallback: 'default',
  });
  return { executablePath: installed.executablePath };
}

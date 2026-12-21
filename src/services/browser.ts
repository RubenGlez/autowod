import { existsSync } from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import {
  Browser,
  BrowserTag,
  ChromeReleaseChannel,
  computeSystemExecutablePath,
  detectBrowserPlatform,
  install,
  resolveBuildId,
} from '@puppeteer/browsers';

export interface ChromeLocation {
  executablePath: string;
  source: 'env' | 'system' | 'downloaded';
}

// Finds the Chrome to drive. GitHub's Ubuntu runners come with Google Chrome
// installed, so nothing needs downloading or caching there; the same goes for
// most desktops. Order: an explicit CHROME_PATH (or PUPPETEER_EXECUTABLE_PATH),
// then the system's Chrome stable, and only if neither exists, a one-off
// download of Chrome stable into ~/.cache/puppeteer.
export async function resolveChrome(
  env: NodeJS.ProcessEnv = process.env
): Promise<ChromeLocation> {
  const explicit = env.CHROME_PATH || env.PUPPETEER_EXECUTABLE_PATH;
  if (explicit) {
    if (existsSync(explicit))
      return { executablePath: explicit, source: 'env' };
    console.log('⚠️ Chrome not found at ' + explicit + ' — looking elsewhere.');
  }

  try {
    const executablePath = computeSystemExecutablePath({
      browser: Browser.CHROME,
      channel: ChromeReleaseChannel.STABLE,
    });
    return { executablePath, source: 'system' };
  } catch {
    // Not installed in the usual place — fall through to a download.
  }

  const platform = detectBrowserPlatform();
  if (!platform) {
    throw new Error(
      'Could not find Chrome on this machine. Install Google Chrome or set CHROME_PATH.'
    );
  }
  console.log('🌐 No Chrome installed here — downloading Chrome stable...');
  const buildId = await resolveBuildId(
    Browser.CHROME,
    platform,
    BrowserTag.STABLE
  );
  const installed = await install({
    browser: Browser.CHROME,
    buildId,
    platform,
    cacheDir: join(homedir(), '.cache', 'puppeteer'),
  });
  return { executablePath: installed.executablePath, source: 'downloaded' };
}

import { spawnSync } from 'child_process';
import { Page } from 'puppeteer-core';

// Since late November 2026 WODBuster sits behind a Cloudflare challenge
// ("Un momento… Verificación de seguridad en curso") on its /athlete pages.
// A normal browser clears it by itself in a few seconds (sometimes after a
// click on the "verify you are human" box). These helpers spot it, give it
// time, click the box if one shows up, and log what happened.

export class ChallengeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChallengeError';
  }
}

// True while the page is Cloudflare's interstitial rather than WODBuster.
// Not the challenge-platform script alone: Cloudflare injects that one into
// ordinary pages too.
export async function isChallengePage(page: Page): Promise<boolean> {
  return page
    .evaluate(() => {
      const title = document.title.toLowerCase();
      const text = (document.body?.innerText ?? '').toLowerCase();
      return (
        /un momento|just a moment|attention required|un instant/.test(title) ||
        text.includes('verificación de seguridad en curso') ||
        text.includes('verifying you are human') ||
        text.includes('verifica que eres un ser humano') ||
        !!document.querySelector(
          '#challenge-form, #challenge-stage, #challenge-running, #cf-challenge-running'
        )
      );
    })
    .catch(() => true); // mid-navigation: treat as "not through yet"
}

export interface WindowMetrics {
  screenX: number;
  screenY: number;
  outerWidth: number;
  outerHeight: number;
  innerWidth: number;
  innerHeight: number;
}

// Maps a viewport point to the virtual screen. Chrome's title bar and side
// borders sit outside the viewport, so the click lands on the widget rather
// than above it.
export function viewportToScreen(
  metrics: WindowMetrics,
  x: number,
  y: number
): { x: number; y: number } {
  const borderX = Math.max(0, (metrics.outerWidth - metrics.innerWidth) / 2);
  const chromeY = Math.max(0, metrics.outerHeight - metrics.innerHeight);
  return {
    x: Math.round(metrics.screenX + borderX + x),
    y: Math.round(metrics.screenY + chromeY + y),
  };
}

function hasXdotool(): boolean {
  return spawnSync('which', ['xdotool']).status === 0;
}

function xdotool(args: string[]): void {
  const result = spawnSync('xdotool', args, { encoding: 'utf-8' });
  if (result.status !== 0) {
    throw new Error(
      (result.stderr || result.stdout || 'xdotool failed').trim()
    );
  }
}

// OS-level click: Turnstile treats CDP mouse events as automation. xdotool
// talks to the Xvfb display the same way a real pointer would.
async function osClick(page: Page, x: number, y: number): Promise<void> {
  const metrics = await page.evaluate(() => ({
    screenX: window.screenX,
    screenY: window.screenY,
    outerWidth: window.outerWidth,
    outerHeight: window.outerHeight,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
  }));
  const start = viewportToScreen(metrics, x - 40, y - 15);
  const end = viewportToScreen(metrics, x, y);
  xdotool(['mousemove', '--sync', String(start.x), String(start.y)]);
  xdotool(['mousemove', '--sync', String(end.x), String(end.y)]);
  xdotool(['click', '--delay', '80', '1']);
}

async function clickTurnstile(page: Page): Promise<boolean> {
  for (const frame of page.frames()) {
    if (!frame.url().includes('challenges.cloudflare.com')) continue;
    const owner = await frame.frameElement().catch(() => null);
    const box = owner ? await owner.boundingBox().catch(() => null) : null;
    if (!box || box.width === 0) continue;
    const x = box.x + Math.min(30, box.width / 2);
    const y = box.y + box.height / 2;
    if (process.env.DISPLAY && hasXdotool()) {
      await osClick(page, x, y);
    } else {
      await page.mouse.move(x - 40, y - 15, { steps: 8 });
      await page.mouse.move(x, y, { steps: 12 });
      await page.mouse.click(x, y, { delay: 80 });
    }
    return true;
  }
  return false;
}

async function cookieNames(page: Page): Promise<string> {
  const cookies = await page.cookies().catch(() => []);
  return cookies.map(c => c.name).join(', ') || 'none';
}

// Waits up to ms for the challenge to go away. Returns true once the page is
// WODBuster again (or if there was no challenge at all).
export async function waitForChallengeToClear(
  page: Page,
  ms = 60000
): Promise<boolean> {
  if (!(await isChallengePage(page))) return true;

  const started = Date.now();
  const ray = await page
    .evaluate(
      () =>
        /Ray ID:\s*([0-9a-f]+)/i.exec(document.body?.innerText ?? '')?.[1] ?? ''
    )
    .catch(() => '');
  console.log(
    '🛡️ Cloudflare security check on ' +
      new URL(page.url()).pathname +
      (ray ? ' (Ray ID ' + ray + ')' : '') +
      ' — waiting up to ' +
      Math.round(ms / 1000) +
      's for it to clear'
  );

  const clickAt = [6000, 15000, 25000, 40000];
  let clicks = 0;
  let sawWidget = false;
  while (Date.now() - started < ms) {
    await new Promise(r => setTimeout(r, 1500));
    if (!(await isChallengePage(page))) {
      await page
        .waitForFunction(() => document.readyState !== 'loading', {
          timeout: 15000,
        })
        .catch(() => {});
      console.log(
        '✅ Cloudflare check cleared after ' +
          Math.round((Date.now() - started) / 1000) +
          's (cookies: ' +
          (await cookieNames(page)) +
          ')'
      );
      return true;
    }
    const elapsed = Date.now() - started;
    if (clicks < clickAt.length && elapsed >= clickAt[clicks]) {
      clicks++;
      const clicked = await clickTurnstile(page).catch(() => false);
      if (clicked) {
        sawWidget = true;
        console.log(
          '🖱️ Clicked the Cloudflare "verify you are human" box' +
            (process.env.DISPLAY && hasXdotool() ? ' (OS click)' : '')
        );
      }
    }
  }

  const frames = page.frames().map(f => {
    try {
      return new URL(f.url()).host || 'about:blank';
    } catch {
      return 'about:blank';
    }
  });
  console.log(
    '❌ Cloudflare check still showing after ' +
      Math.round(ms / 1000) +
      's. Widget seen: ' +
      (sawWidget ? 'yes' : 'no') +
      '; frames: ' +
      frames.join(', ') +
      '; cookies: ' +
      (await cookieNames(page))
  );
  return false;
}

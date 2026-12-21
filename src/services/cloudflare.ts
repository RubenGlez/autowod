import { Page } from 'puppeteer-core';
import { solveChallengeWith2Captcha } from './captcha';

// Since late November 2026 WODBuster sits behind a Cloudflare challenge
// ("Un momento… Verificación de seguridad en curso") on its /user and
// /athlete pages. These helpers spot it and, when it is showing, solve it
// with 2Captcha. A page with no challenge is left alone and 2Captcha is
// not called.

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

async function cookieNames(page: Page): Promise<string> {
  const cookies = await page.cookies().catch(() => []);
  return cookies.map(c => c.name).join(', ') || 'none';
}

async function noteCleared(page: Page, started: number): Promise<void> {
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
}

// Returns true once the page is WODBuster again (or if there was no
// challenge at all). 2Captcha is used only when the interstitial is showing.
export async function waitForChallengeToClear(page: Page): Promise<boolean> {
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
      ' — solving with 2Captcha'
  );

  const solved = await solveChallengeWith2Captcha(page, isChallengePage);
  if (solved || !(await isChallengePage(page))) {
    await noteCleared(page, started);
    return true;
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
      Math.round((Date.now() - started) / 1000) +
      's. Frames: ' +
      frames.join(', ') +
      '; cookies: ' +
      (await cookieNames(page))
  );
  return false;
}

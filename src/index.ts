import { appendFileSync } from 'fs';
import { launch, Page } from 'puppeteer-core';
import { EMAIL_INPUT, isLoginPage, login } from './services/auth';
import { restoreSession, saveSession } from './services/session';
import {
  goToReservations,
  processReservations,
  reportResults,
} from './services/reservation';
import {
  bookViaApi,
  ensureApiAccess,
  Opening,
  waitForOpening,
} from './services/api';
import { ChallengeError, waitForChallengeToClear } from './services/cloudflare';
import {
  madridClock,
  parseWaitUntil,
  PREWARM_MS,
  sleepUntil,
} from './services/timing';
import { startVirtualDisplay } from './services/display';
import { resolveChrome } from './services/browser';
import {
  alreadyCheckedAfter,
  coveredDates,
  loadState,
  saveState,
  updateState,
} from './services/state';
import {
  isCI,
  baseUrl,
  email,
  password,
  reservationsPreferences,
  settings,
} from './config';
import { describeSettings } from './settings';
import { ReservationResult } from './types';

// Shows the settings as AutoWOD understood them (log and job summary), and
// stops the run — red — when one can't be used.
function checkSettings(): boolean {
  const block = describeSettings(settings);
  console.log(block);
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) appendFileSync(summary, block + '\n');
  for (const name of settings.obsolete) {
    console.log(
      '⚠️ ' + name + ' is no longer used by AutoWOD 3 — you can delete it.'
    );
  }
  if (settings.errors.length === 0) return true;
  for (const e of settings.errors) console.error('❌ ' + e);
  process.exitCode = 1;
  return false;
}

type DayResults = Array<{ weekDay: string; result: ReservationResult }>;

interface BookOptions {
  covered: Set<string>;
  first?: Opening;
}

// Books through WODBuster's JSON handlers (the session is already through
// Cloudflare by now). If Cloudflare challenges them again, open the
// reservations page so the check can clear, then try again; the old
// click-the-buttons flow is the last resort.
async function book(page: Page, opts: BookOptions): Promise<DayResults> {
  try {
    console.log("Booking through WODBuster's booking API...");
    return await bookViaApi(page, reservationsPreferences, opts);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!(error instanceof ChallengeError)) {
      console.log(
        '⚠️ Booking API failed (' +
          message +
          ') — falling back to the reservations page.'
      );
      if (!(await goToReservations(page))) {
        throw new Error(
          'Cloudflare security check on the reservations page did not clear'
        );
      }
      return processReservations(page, reservationsPreferences);
    }
    console.log(
      '🛡️ ' +
        message +
        ' — opening the reservations page to let the check clear.'
    );
  }

  if (!(await goToReservations(page))) {
    throw new Error(
      'Cloudflare security check did not clear: WODBuster blocks this runner'
    );
  }
  try {
    console.log('Retrying the booking API now that the check has cleared...');
    return await bookViaApi(page, reservationsPreferences, opts);
  } catch (error) {
    console.log(
      '⚠️ Booking API failed again (' +
        (error instanceof Error ? error.message : error) +
        ') — using the reservations page.'
    );
    await goToReservations(page);
    return processReservations(page, reservationsPreferences);
  }
}

function onGymSite(url: string): boolean {
  const { host, pathname } = new URL(url);
  return (
    host.endsWith('.wodbuster.com') &&
    host !== 'www.wodbuster.com' &&
    !isLoginPage(url) &&
    !pathname.toLowerCase().startsWith('/account/')
  );
}

// Opens the login page. A browser WODBuster still has a session for (cookies
// restored from the last run) is sent on to the gym's own site instead,
// through Cloudflare's check. Returns where it ended up.
async function openLoginPage(
  page: Page
): Promise<'login form' | 'logged in' | 'unknown'> {
  console.log('Opening the login page...');
  // Don't wait for every script and tracker on the page: the login form is
  // all we need, and login() waits for it.
  await page.goto(`${baseUrl}/account/login.aspx`, {
    waitUntil: 'domcontentloaded',
  });
  await waitForChallengeToClear(page);
  // No helper functions inside: tsx would wrap them in a __name() call
  // that doesn't exist in the browser.
  await page
    .waitForFunction(
      (input: string) =>
        !!(document.querySelector(input) as HTMLElement | null)?.offsetParent ||
        (location.host.endsWith('.wodbuster.com') &&
          location.host !== 'www.wodbuster.com' &&
          !location.pathname.toLowerCase().startsWith('/account/')),
      { timeout: 20000, polling: 500 },
      EMAIL_INPUT
    )
    .catch(() => {});
  if (isLoginPage(page.url())) return 'login form';
  if (onGymSite(page.url())) return 'logged in';
  return 'unknown';
}

// Forgets the restored cookies and logs in from scratch, exactly as before
// AutoWOD remembered its browser.
async function freshLogin(page: Page): Promise<void> {
  const browser = page.browser();
  await browser.deleteCookie(...(await browser.cookies())).catch(() => {});
  if ((await openLoginPage(page)) === 'logged in') return;
  console.log('Logging in...');
  await login(page, email, password);
}

async function main() {
  if (!checkSettings()) return;

  const state = loadState();
  const openingAt = parseWaitUntil(process.env.OPENING_AT);
  if (alreadyCheckedAfter(state, openingAt)) {
    console.log(
      '✅ An earlier run already went through the classes after ' +
        madridClock(openingAt as number) +
        ' (Spain time) — nothing left to do.'
    );
    return;
  }
  const covered = coveredDates(state);

  // A scheduled run arrives up to 5h early: sleep (no browser yet) until a
  // few minutes before the booking time, then log in and get past Cloudflare
  // while there's time to spare, so the booking itself goes out on the second.
  const waitUntil = parseWaitUntil(process.env.WAIT_UNTIL);
  if (waitUntil) {
    const prewarmAt = waitUntil - PREWARM_MS;
    console.log(
      '⏳ Booking at ' +
        madridClock(waitUntil) +
        ' (Spain time). Logging in at ' +
        madridClock(Math.max(prewarmAt, Date.now())) +
        '.'
    );
    await sleepUntil(prewarmAt);
  }

  // Look like the ordinary Chrome this is: no faked User-Agent (a Windows
  // Chrome 91 claim on a Linux Chrome is an easy bot tell), no automation
  // flag. In GitHub Actions Chrome gets a virtual screen (Xvfb), so it runs
  // with a real window instead of in headless mode.
  const stopDisplay = isCI ? await startVirtualDisplay() : null;
  const withWindow = !isCI || !!process.env.DISPLAY;
  const chrome = await resolveChrome();
  console.log(
    '🌐 Using Chrome at ' + chrome.executablePath + ' (' + chrome.source + ')'
  );
  const browser = await launch({
    executablePath: chrome.executablePath,
    headless: !withWindow,
    slowMo: isCI ? 0 : 50,
    defaultViewport: null,
    ignoreDefaultArgs: ['--enable-automation'],
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-blink-features=AutomationControlled',
      '--window-size=1280,800',
      // WODBuster localizes from the browser language, and the fallback
      // flow matches the booking buttons by their Spanish text.
      '--lang=es-ES',
      '--accept-lang=es-ES,es',
    ],
  });

  let loggedIn = false;
  try {
    console.log('Creating new page...');
    const page = await browser.newPage();
    const fingerprint = await page.evaluate(() => ({
      ua: navigator.userAgent,
      webdriver: navigator.webdriver,
      languages: navigator.languages.join(','),
    }));
    console.log(
      `🌐 ${await browser.version()} ${withWindow ? 'with a (virtual) window' : 'headless'} — UA "${fingerprint.ua}", webdriver: ${fingerprint.webdriver}, languages: ${fingerprint.languages}`
    );
    if (!fingerprint.languages.startsWith('es')) {
      await page.setExtraHTTPHeaders({ 'Accept-Language': 'es-ES,es;q=0.9' });
    }

    // The previous run's WODBuster cookies, if any: with them WODBuster
    // recognises this browser (no "new login" email), and if the session is
    // still good there's no login at all.
    const restored = await restoreSession(browser, email, password);
    const landed = await openLoginPage(page);
    const where = new URL(page.url());
    if (landed === 'logged in') {
      console.log(
        `🔐 Still logged in from the last run — skipping login (at ${where.host}${where.pathname})`
      );
      try {
        await ensureApiAccess(page);
      } catch (error) {
        // The remembered session looked fine but the booking API disagrees.
        console.log(
          '🔑 The remembered session did not work (' +
            (error instanceof Error ? error.message : String(error)) +
            ') — logging in from scratch.'
        );
        await freshLogin(page);
        await ensureApiAccess(page);
      }
    } else if (landed === 'unknown' && restored > 0) {
      console.log(
        `🔑 Unexpected page with the remembered browser (at ${where.host}${where.pathname}) — logging in from scratch.`
      );
      await freshLogin(page);
      await ensureApiAccess(page);
    } else {
      console.log('Logging in...');
      await login(page, email, password);
      await ensureApiAccess(page);
    }
    loggedIn = true;
    await saveSession(browser, email, password);

    const first = waitUntil
      ? await waitForOpening(page, reservationsPreferences, {
          waitUntil,
          covered,
        })
      : undefined;
    const dayResults = await book(page, { covered, first });
    reportResults(dayResults);
    saveState(
      updateState(
        state,
        dayResults.map(({ result }) => ({ date: result.date, result }))
      )
    );
  } catch (error) {
    console.error(
      'Error in the script:',
      error instanceof Error ? error.message : error
    );
    process.exitCode = 1;
  } finally {
    // Again after booking, in case WODBuster refreshed a cookie meanwhile.
    if (loggedIn) await saveSession(browser, email, password);
    await browser.close();
    stopDisplay?.();
    console.log('Script finished');
  }
}

main();

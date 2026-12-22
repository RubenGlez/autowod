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
  findNextOpening,
  Opening,
  waitForOpening,
} from './services/api';
import { APPROACH_MS, LearnedOpening, learnOpening } from './gate';
import { ChallengeError, waitForChallengeToClear } from './services/cloudflare';
import { installTurnstileInterceptor } from './services/captcha';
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
  hasPendingRetry,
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
  await waitForChallengeToClear(page);
}

// Writes a line to the job summary (when there is one).
function summarize(markdown: string): void {
  const summary = process.env.GITHUB_STEP_SUMMARY;
  if (summary) appendFileSync(summary, markdown + '\n');
}

function describeOpening(opening: LearnedOpening | undefined): string {
  if (!opening) {
    return "🕒 AutoWOD couldn't read yet when your gym opens bookings. It will try again in a few hours; until then it books what's open whenever it runs.";
  }
  const times = new Set(Object.values(opening.byWeekday).concat(opening.last));
  const detail =
    times.size > 1
      ? ' (by day: ' +
        Object.entries(opening.byWeekday)
          .map(([d, t]) => d + ' ' + t)
          .join(', ') +
        ')'
      : '';
  return (
    '🕒 Your gym opens bookings at ' +
    opening.last +
    ' (Spain time)' +
    detail +
    ", as WODBuster's countdown shows. AutoWOD keeps checking it, so nothing to set."
  );
}

interface PassResult {
  ok: boolean;
  nextOpening: number | null; // epoch ms, from WODBuster's countdown
}

// One go: start Chrome, log in (or reuse the remembered session), wait for
// the opening if there is one to wait for, book, and read when bookings open
// next. Saves the state (bookings, learned opening) before returning.
async function bookingPass(
  waitUntil: number | null,
  withWindow: boolean
): Promise<PassResult> {
  const chrome = await resolveChrome();
  console.log(
    '🌐 Using Chrome at ' + chrome.executablePath + ' (' + chrome.source + ')'
  );
  // Look like the ordinary Chrome this is: no faked User-Agent (a Windows
  // Chrome 91 claim on a Linux Chrome is an easy bot tell), no automation
  // flag. In GitHub Actions Chrome gets a virtual screen (Xvfb), so it runs
  // with a real window instead of in headless mode.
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
      // WODBuster localizes from the browser language. The click-the-buttons
      // fallback matches the booking controls by the labels WODBuster
      // renders, so Chrome requests the language those labels use.
      '--lang=es-ES',
      '--accept-lang=es-ES,es',
    ],
  });

  let loggedIn = false;
  let state = loadState();
  const result: PassResult = { ok: false, nextOpening: null };
  try {
    console.log('Creating new page...');
    const page = await browser.newPage();
    // Must run before the first navigation: Cloudflare Challenge mode
    // calls turnstile.render once, and the parameters are gone after that.
    await installTurnstileInterceptor(page);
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
        await waitForChallengeToClear(page);
        await ensureApiAccess(page);
      }
    } else if (landed === 'unknown' && restored > 0) {
      console.log(
        `🔑 Unexpected page with the remembered browser (at ${where.host}${where.pathname}) — logging in from scratch.`
      );
      await freshLogin(page);
      await waitForChallengeToClear(page);
      await ensureApiAccess(page);
    } else {
      console.log('Logging in...');
      await login(page, email, password);
      await waitForChallengeToClear(page);
      await ensureApiAccess(page);
    }
    loggedIn = true;
    await saveSession(browser, email, password);

    const covered = coveredDates(state);
    const first = waitUntil ? await waitForOpening(page, waitUntil) : undefined;
    const dayResults = await book(page, { covered, first });
    reportResults(dayResults);
    state = updateState(
      state,
      dayResults.map(({ result }) => ({ date: result.date, result }))
    );
    result.ok = true;
    // A leftover booking problem fails the job (red). A later pass in the
    // same run can still clear it, so this follows the latest results.
    if (dayResults.some(({ result: r }) => r.problem)) {
      console.error(
        '❌ A chosen class was not booked. See "Needs your attention" above.'
      );
      process.exitCode = 1;
    } else {
      process.exitCode = 0;
    }

    // When do bookings open next? Learned every time, so a gym that changes
    // its opening time is followed. Never fails the run.
    try {
      const next = await findNextOpening(page);
      const learned = next?.opensAt
        ? learnOpening(state.opening, next.opensAt, Date.now())
        : null;
      if (learned && next?.opensAt) {
        if (state.opening?.last !== learned.last)
          console.log(
            '🕒 Learned: your gym opens bookings at ' +
              learned.last +
              ' (Spain time)' +
              (state.opening ? ' — it was ' + state.opening.last : '') +
              '.'
          );
        state.opening = learned;
        delete state.learnAttemptAt;
        result.nextOpening = next.opensAt;
        console.log(
          '🕒 Next opening: ' +
            next.date +
            ' opens at ' +
            madridClock(next.opensAt) +
            ' (Spain time).'
        );
      } else {
        console.log(
          "🕒 WODBuster didn't give a usable countdown this time — keeping " +
            (state.opening
              ? 'the opening time learned before (' + state.opening.last + ').'
              : 'no opening time yet.')
        );
      }
    } catch (error) {
      console.log(
        '⚠️ Could not read when bookings open next (' +
          (error instanceof Error ? error.message : String(error)) +
          ').'
      );
    }
    summarize(describeOpening(state.opening));
  } catch (error) {
    console.error(
      'Error in the script:',
      error instanceof Error ? error.message : error
    );
    process.exitCode = 1;
  } finally {
    saveState(state);
    // Again after booking, in case WODBuster refreshed a cookie meanwhile.
    if (loggedIn) await saveSession(browser, email, password);
    await browser.close();
  }
  return result;
}

async function main() {
  let state = loadState();
  // Nothing learned yet: note the attempt (even if the settings turn out to
  // be wrong), so the gate doesn't send a run every two hours.
  if (!state.opening) {
    state = { ...state, learnAttemptAt: Date.now() };
    saveState(state);
  }
  if (!checkSettings()) return;

  const openingAt = parseWaitUntil(process.env.OPENING_AT);
  if (alreadyCheckedAfter(state, openingAt) && !hasPendingRetry(state)) {
    console.log(
      '✅ An earlier run already went through the classes after ' +
        madridClock(openingAt as number) +
        ' (Spain time) — nothing left to do.'
    );
    return;
  }

  const scheduled = process.env.EVENT_NAME === 'schedule';
  const stopDisplay = isCI ? await startVirtualDisplay() : null;
  const withWindow = !isCI || !!process.env.DISPLAY;
  try {
    let waitUntil = parseWaitUntil(process.env.WAIT_UNTIL);
    for (let pass = 1; pass <= 2; pass++) {
      // A scheduled run arrives up to 5h early: sleep (no browser yet) until
      // a few minutes before the opening, then log in and get past
      // Cloudflare while there's time to spare, so the booking itself goes
      // out on the second.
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
      const { ok, nextOpening } = await bookingPass(waitUntil, withWindow);
      // A scheduled run that didn't know the opening yet (so it booked
      // straight away) stays for the opening when it's close enough.
      if (!ok || !scheduled || waitUntil || !nextOpening) break;
      const ahead = nextOpening - Date.now();
      if (ahead <= 0 || ahead > APPROACH_MS) break;
      console.log(
        '⏳ Bookings open in ' +
          Math.round(ahead / 60000) +
          ' min — this run stays and books on the second.'
      );
      waitUntil = nextOpening;
    }
  } finally {
    stopDisplay?.();
    console.log('Script finished');
  }
}

main();

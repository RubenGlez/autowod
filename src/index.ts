import { launch, Page } from 'puppeteer-core';
import { login } from './services/auth';
import {
  goToReservations,
  processReservations,
  reportResults,
} from './services/reservation';
import { bookViaApi } from './services/api';
import { ChallengeError } from './services/cloudflare';
import { startVirtualDisplay } from './services/display';
import { resolveChrome } from './services/browser';
import {
  allDatesCovered,
  getUpcomingBookableDates,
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
} from './config';
import { ReservationResult } from './types';

function validateConfig() {
  const missing: string[] = [];
  if (!email) missing.push('EMAIL');
  if (!password) missing.push('PASSWORD');

  if (missing.length > 0) {
    console.error(
      `❌ Missing required secrets: ${missing.join(', ')}\n` +
        `Go to your repository Settings → Secrets and variables → Actions and add them.`
    );
    process.exit(1);
  }

  const hasAnyDay = Object.values(reservationsPreferences).some(v => v);
  if (!hasAnyDay) {
    console.warn(
      `⚠️ No days configured — set at least one of MONDAY…SUNDAY in your repository variables ` +
        `(Settings → Secrets and variables → Actions → Variables tab).`
    );
  }
}

type DayResults = Array<{ weekDay: string; result: ReservationResult }>;

// Books through WODBuster's JSON handlers first. If Cloudflare challenges
// them, open the reservations page so the check can clear in the browser,
// then try again; the old click-the-buttons flow is the last resort.
async function book(page: Page): Promise<DayResults> {
  try {
    console.log("Booking through WODBuster's booking API...");
    return await bookViaApi(page, reservationsPreferences);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!(error instanceof ChallengeError)) {
      console.log(
        `⚠️ Booking API failed (${message}) — falling back to the reservations page.`
      );
      if (!(await goToReservations(page))) {
        throw new Error(
          'Cloudflare security check on the reservations page did not clear'
        );
      }
      return processReservations(page, reservationsPreferences);
    }
    console.log(
      `🛡️ ${message} — opening the reservations page to let the check clear.`
    );
  }

  if (!(await goToReservations(page))) {
    throw new Error(
      'Cloudflare security check did not clear: WODBuster blocks this runner'
    );
  }
  try {
    console.log('Retrying the booking API now that the check has cleared...');
    return await bookViaApi(page, reservationsPreferences);
  } catch (error) {
    console.log(
      `⚠️ Booking API failed again (${error instanceof Error ? error.message : error}) — using the reservations page.`
    );
    await goToReservations(page);
    return processReservations(page, reservationsPreferences);
  }
}

async function main() {
  validateConfig();

  const state = loadState();
  const upcomingDates = getUpcomingBookableDates();
  if (allDatesCovered(state, upcomingDates)) {
    console.log(
      `✅ All upcoming sessions already handled (${upcomingDates.join(', ')}) — skipping run.`
    );
    return;
  }

  // Look like the ordinary Chrome this is: no faked User-Agent (a Windows
  // Chrome 91 claim on a Linux Chrome is an easy bot tell), no automation
  // flag. In GitHub Actions Chrome gets a virtual screen (Xvfb), so it runs
  // with a real window instead of in headless mode.
  const stopDisplay = isCI ? await startVirtualDisplay() : null;
  const withWindow = !isCI || !!process.env.DISPLAY;
  const chrome = await resolveChrome();
  console.log('🌐 Using Chrome at ' + chrome.executablePath + ' (' + chrome.source + ')');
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

    const loginUrl = `${baseUrl}/account/login.aspx`;

    console.log('Opening the login page...');
    await page.goto(loginUrl);

    console.log('Logging in...');
    await login(page, email, password);

    const dayResults = await book(page);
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
    await browser.close();
    stopDisplay?.();
    console.log('Script finished');
  }
}

main();

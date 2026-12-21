import { appendFileSync } from 'fs';
import type { ElementHandle, Page } from 'playwright-core';
import {
  ButtonText,
  DayPreference,
  ReservationPreferences,
  ReservationResult,
  WeekDay,
} from '../types';
import { email } from '../config';
import { SCAN_DAYS } from '../settings';
import { describePage } from './diagnostics';
import { EMAIL_INPUT } from './auth';
import { gymToday } from './date';
import { waitForChallengeToClear } from './cloudflare';

// Opens the reservations page and lets a Cloudflare check on it clear.
// Returns false if the check never went away.
export async function goToReservations(page: Page): Promise<boolean> {
  const todayInSeconds = Math.floor(gymToday().getTime() / 1000);

  const currentUrl = page.url();
  const currentDomain = new URL(currentUrl).origin;

  await page.goto(`${currentDomain}/athlete/reservas.aspx?t=${todayInSeconds}`);
  const cleared = await waitForChallengeToClear(page);
  if (!(await waitForSlots(page))) {
    await logPage(page, 'The reservations page showed no classes');
  }
  return cleared;
}

// Logs what the page shows when it isn't what we expected, so a run log tells
// "not logged in" or "a different page" apart from "no classes that day".
async function logPage(page: Page, why: string): Promise<void> {
  console.log(
    `🩺 ${why}. The page shows:\n   ${await describePage(page, email, {
      // The reservations page lists the athletes booked into each class:
      // keep their names out of the public run log.
      includeText: false,
      controlSelector: 'button, input[type=submit]',
      extraSelectors: {
        'class slots': '[data-magellan-destination]',
        'next-day link (a.next)': 'a.next',
        'login form': EMAIL_INPUT,
      },
    })}`
  );
}

// WODBuster renders a day's classes from script after the page loads, so the
// slots aren't there yet when goto() returns — reading straight away reported
// "no slot" for the first day. Wait for the slots, or for the countdown a day
// shows until its booking window opens, or give up after `ms`.
async function waitForSlots(page: Page, ms = 15000): Promise<boolean> {
  return page
    .waitForFunction(
      () =>
        !!document.querySelector('[data-magellan-destination]') ||
        document.body.innerText.includes('Disponible en'),
      undefined,
      { timeout: ms, polling: 250 }
    )
    .then(() => true)
    .catch(() => false);
}

export async function getReservationState(
  reservationButton: ElementHandle<Element>
): Promise<ButtonText | null> {
  const buttonText = await reservationButton.evaluate(el =>
    el.textContent?.trim()
  );
  return (buttonText || null) as ButtonText | null;
}

export function getReservationKey(time: string): string {
  return `h${time.replace(':', '')}00`;
}

export async function goToNextDay(page: Page): Promise<void> {
  try {
    await page.waitForSelector('a.next');
  } catch (error) {
    await logPage(page, 'No next-day link (a.next) on the reservations page');
    throw error;
  }
  await page.click('a.next');
  await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
  await waitForSlots(page);
}

export async function getWeekDayFromUrl(page: Page): Promise<string> {
  const url = await page.url();
  const weekDayInSeconds = url.split('=')[1];
  const weekDay = new Date(Number(weekDayInSeconds) * 1000);
  return weekDay
    .toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' })
    .toLocaleLowerCase();
}

export async function getDateFromUrl(page: Page): Promise<string> {
  const url = await page.url();
  const weekDayInSeconds = url.split('=')[1];
  return Intl.DateTimeFormat('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(new Date(Number(weekDayInSeconds) * 1000));
}

export function getISODateFromUrl(page: Page): string {
  const seconds = page.url().split('=')[1];
  return new Date(Number(seconds) * 1000).toISOString().split('T')[0];
}

async function findReservationButton(
  page: Page,
  reservationKey: string,
  className: string | null
): Promise<ElementHandle<Element> | 'no such class' | null> {
  // Once a class's workout is published, a "Wod" button (class `wod`) that
  // only shows the workout sits before its booking button — skip it.
  const buttons = await page.$$(
    `div[data-magellan-destination="${reservationKey}"] button:not(.wod)`
  );

  if (buttons.length === 0) return null;
  if (!className) return buttons[0];

  // Never book another class instead of the one asked for. Every class at
  // this time shares the slot's section, so match on each button's own class
  // block: the widest ancestor inside the section that holds no other
  // booking button. (Reading the whole section matched the first button.)
  const wanted = looseText(className);
  for (const button of buttons) {
    const classText = await button.evaluate(el => {
      const section = el.closest('[data-magellan-destination]');
      let block: Element = el;
      while (block.parentElement && block.parentElement !== section) {
        const parent = block.parentElement;
        if (parent.querySelectorAll('button:not(.wod)').length > 1) break;
        block = parent;
      }
      return block.textContent ?? '';
    });
    if (looseText(classText).includes(wanted)) return button;
  }
  return 'no such class';
}

// Lower-case, no accents, single spaces (same as the booking API's matching).
function looseText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export async function makeReservation(
  page: Page,
  preference: DayPreference
): Promise<ReservationResult> {
  const { time, className } = preference;
  const weekDay = await getWeekDayFromUrl(page);
  const date = getISODateFromUrl(page);
  const pageTitle = await page.$('.mainTitle');
  const pageTitleText = (await pageTitle?.evaluate(el => el.textContent)) ?? '';

  const reservationKey = getReservationKey(time);
  const reservationButton = await findReservationButton(
    page,
    reservationKey,
    className
  );

  if (reservationButton === 'no such class') {
    const problem = `No "${className}" class at ${time} on ${await getDateFromUrl(
      page
    )}. Nothing was booked: fix the class name in ${weekDay.toUpperCase()}, or leave just the time.`;
    return {
      success: false,
      message: `🔍 ${problem}`,
      weekDay,
      date,
      time,
      problem,
    };
  }

  if (!reservationButton) {
    // List the slots the page does show, so a log tells "no class at that
    // time" apart from "the day isn't open yet" or a changed page layout.
    const slots = await page
      .$$eval('[data-magellan-destination]', els =>
        els.map(el => {
          const key = el.getAttribute('data-magellan-destination');
          const button = el.querySelector('button')?.textContent?.trim();
          return button ? `${key} (${button})` : key;
        })
      )
      .catch(() => []);
    const problem = `No class at ${time} on ${await getDateFromUrl(
      page
    )}. Nothing was booked. The page shows ${
      slots.length ? slots.join(', ') : 'no classes'
    }`;
    return {
      success: false,
      message: `🔍 ${problem}`,
      weekDay,
      date,
      time,
      problem,
    };
  }

  const state = await getReservationState(reservationButton);

  if (!state) {
    return {
      success: false,
      message: `⚠️ Unable to determine reservation status for ${await getDateFromUrl(
        page
      )} at ${time}`,
      weekDay,
      time,
    };
  }

  const result: ReservationResult = {
    success: true,
    message: '',
    weekDay,
    date,
    time,
    state,
  };

  switch (state) {
    case 'Entrenar':
      await reservationButton.click();
      await page
        .waitForLoadState('networkidle', { timeout: 5000 })
        .catch(() => {});
      result.message = `✅ ${pageTitleText} - Successfully booked! 💪`;
      break;
    case 'Avisar':
      await reservationButton.click();
      await page
        .waitForLoadState('networkidle', { timeout: 5000 })
        .catch(() => {});
      result.message = `⏳ ${pageTitleText} - Added to waiting list. Fingers crossed! 🤞`;
      break;
    case 'Cambiar':
      result.message = `⚠️ ${pageTitleText} - You're already booked for a different time slot`;
      result.success = false;
      break;
    case 'Finalizada':
      result.message = `❌ ${pageTitleText} - This class has already finished`;
      result.success = false;
      break;
    case 'Borrar':
      result.message = `ℹ️ ${pageTitleText} - You're already booked`;
      result.success = false;
      break;
    case 'No avisar':
      result.message = `ℹ️ ${pageTitleText} - You're already on the waiting list`;
      result.success = false;
      break;
    default:
      result.message = `⚠️ ${pageTitleText} - Unrecognised button "${String(
        state
      ).trim()}" at ${time} — not booked`;
      result.success = false;
  }

  return result;
}

// Label for a result in the summary table.
export function statusLabel(result: ReservationResult): string {
  if (result.state === 'Entrenar' && result.success) return '✅ Booked';
  if (result.state === 'Avisar' && result.success) return '⏳ Waitlisted';
  if (result.state === 'Borrar') return 'ℹ️ Already booked';
  if (result.state === 'No avisar') return 'ℹ️ Already waitlisted';
  if (result.state === 'Finalizada') return '❌ Class already finished';
  if (result.state === 'Cambiar') return '⚠️ Booked at a different time';
  if (result.message.startsWith('🔒')) return '🔒 Not open yet';
  if (result.problem) return '⚠️ Not booked — see below';
  return '❌ Not booked';
}

export function resultsMarkdown(
  dayResults: Array<{ weekDay: string; result: ReservationResult }>
): string {
  const rows = dayResults.map(({ weekDay, result }) => {
    const day = weekDay.charAt(0).toUpperCase() + weekDay.slice(1);
    return `| ${day} ${result.date ?? ''} | ${result.time ?? '—'} | ${statusLabel(result)} |`;
  });
  const lines = ['## 🏋️ AutoWOD booking results', ''];
  if (rows.length === 0) {
    lines.push('Nothing new to book this time.', '');
  } else {
    lines.push(
      '| Day | Time | Status |',
      '|-----|------|--------|',
      ...rows,
      ''
    );
  }
  const problems = dayResults.filter(({ result }) => result.problem);
  if (problems.length > 0) {
    lines.push('### ⚠️ Needs your attention', '');
    for (const { result } of problems) lines.push('- ' + result.problem);
    lines.push('');
  }
  return lines.join('\n');
}

// Logs the one-line summary and writes the results to the job summary.
export function reportResults(
  dayResults: Array<{ weekDay: string; result: ReservationResult }>
): void {
  const count = (label: string) =>
    dayResults.filter(({ result }) => statusLabel(result) === label).length;
  const problems = dayResults.filter(({ result }) => result.problem).length;
  console.log(
    `📊 Summary -> booked: ${count('✅ Booked')}, waitlist: ${count('⏳ Waitlisted')}, already booked: ${count('ℹ️ Already booked')}, not open yet: ${count('🔒 Not open yet')}, problems: ${problems}`
  );
  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (summaryFile) appendFileSync(summaryFile, resultsMarkdown(dayResults));
}

// The old click-the-buttons flow, used only when the booking API fails.
// Walks the calendar day by day from today, books the chosen days, and stops
// at the first day that isn't open yet (or after SCAN_DAYS).
export async function processReservations(
  page: Page,
  preferences: ReservationPreferences
): Promise<Array<{ weekDay: string; result: ReservationResult }>> {
  const dayResults: Array<{ weekDay: string; result: ReservationResult }> = [];

  for (let i = 0; i < SCAN_DAYS; i++) {
    const weekDay = (await getWeekDayFromUrl(page)) as WeekDay;
    const preference = preferences[weekDay];

    if (preference) {
      const notOpen = await page
        .evaluate(() => document.body.innerText.includes('Disponible en'))
        .catch(() => false);
      if (notOpen) {
        console.log(
          `📆 ${getISODateFromUrl(page)} is not open for booking yet — stopping.`
        );
        break;
      }
      const result = await makeReservation(page, preference);
      dayResults.push({ weekDay, result });
      console.log(result.message);
    }

    if (i === SCAN_DAYS - 1) break;

    // Past the gym's horizon the calendar's "next" control no longer
    // advances the date, so stop instead of re-processing the same day.
    const dateBefore = getISODateFromUrl(page);
    await goToNextDay(page);
    if (getISODateFromUrl(page) === dateBefore) {
      console.log(
        `📆 ${dateBefore} is the last bookable day for now — stopping.`
      );
      break;
    }
  }

  return dayResults;
}

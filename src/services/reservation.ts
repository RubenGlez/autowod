import { appendFileSync } from 'fs';
import { Page, ElementHandle } from 'puppeteer-core';
import {
  ButtonText,
  ReservationPreferences,
  ReservationResult,
  WeekDay,
} from '../types';
import { availableDays, email } from '../config';
import { describePage } from './diagnostics';
import { gymToday } from './date';
import { waitForChallengeToClear } from './cloudflare';

export function parsePreferenceValue(value: string | null): {
  time: string | null;
  className: string | null;
} {
  if (!value) return { time: null, className: null };
  const [time, className] = value.split('|');
  return { time: time.trim() || null, className: className?.trim() || null };
}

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
      'class slots': '[data-magellan-destination]',
      'next-day link (a.next)': 'a.next',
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
  await page.waitForNetworkIdle({ timeout: 5000 }).catch(() => {});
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
): Promise<ElementHandle<Element> | null> {
  // Once a class's workout is published, a "Wod" button (class `wod`) that
  // only shows the workout sits before its booking button — skip it.
  const buttons = await page.$$(
    `div[data-magellan-destination="${reservationKey}"] button:not(.wod)`
  );

  if (buttons.length === 0) return null;
  if (!className || buttons.length === 1) return buttons[0];

  for (const button of buttons) {
    const sectionText = await button.evaluate(el => {
      const section = el.closest('[data-magellan-destination]');
      return section?.textContent ?? '';
    });
    if (sectionText.toLowerCase().includes(className.toLowerCase())) {
      return button;
    }
  }

  console.log(
    `⚠️ Class "${className}" not found at this time slot — using first available`
  );
  return buttons[0];
}

export async function makeReservation(
  page: Page,
  preference: string | null
): Promise<ReservationResult> {
  const { time, className } = parsePreferenceValue(preference);
  const weekDay = await getWeekDayFromUrl(page);
  const date = getISODateFromUrl(page);
  const pageTitle = await page.$('.mainTitle');
  const pageTitleText = (await pageTitle?.evaluate(el => el.textContent)) ?? '';

  if (!time) {
    return {
      success: false,
      message: `📅 No time scheduled for ${weekDay}s`,
      weekDay,
      date,
    };
  }

  const reservationKey = getReservationKey(time);
  const reservationButton = await findReservationButton(
    page,
    reservationKey,
    className
  );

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
    return {
      success: false,
      message: `🔍 No reservation slot found for ${await getDateFromUrl(
        page
      )} at ${time} — page shows ${
        slots.length ? slots.join(', ') : 'no slots'
      }`,
      weekDay,
      time,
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
      await page.waitForNetworkIdle({ timeout: 5000 }).catch(() => {});
      result.message = `✅ ${pageTitleText} - Successfully booked! 💪`;
      break;
    case 'Avisar':
      await reservationButton.click();
      await page.waitForNetworkIdle({ timeout: 5000 }).catch(() => {});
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

function writeJobSummary(
  dayResults: Array<{ weekDay: string; result: ReservationResult }>,
  counts: {
    booked: number;
    waitlisted: number;
    alreadyBooked: number;
    skipped: number;
    other: number;
  }
) {
  const summaryFile = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryFile) return;

  const statusLabel = (result: ReservationResult): string => {
    if (!result.time) return '⏭️ Skipped';
    if (result.state === 'Entrenar' && result.success) return '✅ Booked';
    if (result.state === 'Avisar' && result.success) return '⏳ Waitlisted';
    if (result.state === 'Borrar') return 'ℹ️ Already booked';
    if (result.state === 'No avisar') return 'ℹ️ Already waitlisted';
    if (result.state === 'Finalizada') return '❌ Class already finished';
    if (result.state === 'Cambiar') return '⚠️ Booked at a different time';
    return '🔍 Slot not found';
  };

  const rows = dayResults.map(({ weekDay, result }) => {
    const day = weekDay.charAt(0).toUpperCase() + weekDay.slice(1);
    const time = result.time ?? '—';
    return `| ${day} | ${time} | ${statusLabel(result)} |`;
  });

  const totals = [
    counts.booked > 0 ? `**${counts.booked} booked**` : null,
    counts.waitlisted > 0 ? `${counts.waitlisted} waitlisted` : null,
    counts.alreadyBooked > 0 ? `${counts.alreadyBooked} already booked` : null,
    counts.skipped > 0 ? `${counts.skipped} skipped` : null,
    counts.other > 0 ? `${counts.other} other` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  const lines = [
    '## 🏋️ AutoWOD Booking Results',
    '',
    '| Day | Time | Status |',
    '|-----|------|--------|',
    ...rows,
    '',
    totals,
    '',
  ];

  appendFileSync(summaryFile, lines.join('\n'));
}

// Counts the results, logs the one-line summary and writes the job summary.
export function reportResults(
  dayResults: Array<{ weekDay: string; result: ReservationResult }>
): void {
  let booked = 0;
  let waitlisted = 0;
  let alreadyBooked = 0;
  let other = 0;
  let skipped = 0;

  for (const { result } of dayResults) {
    if (!result.time) {
      skipped++;
    } else if (result.state === 'Entrenar' && result.success) {
      booked++;
    } else if (
      (result.state === 'Avisar' && result.success) ||
      result.state === 'No avisar'
    ) {
      waitlisted++;
    } else if (result.state === 'Borrar') {
      alreadyBooked++;
    } else {
      other++;
    }
  }

  console.log(
    `📊 Summary -> booked: ${booked}, waitlist: ${waitlisted}, already booked: ${alreadyBooked}, skipped (no time): ${skipped}, other: ${other}`
  );

  writeJobSummary(dayResults, {
    booked,
    waitlisted,
    alreadyBooked,
    skipped,
    other,
  });
}

export async function processReservations(
  page: Page,
  preferences: ReservationPreferences
): Promise<Array<{ weekDay: string; result: ReservationResult }>> {
  const dayResults: Array<{ weekDay: string; result: ReservationResult }> = [];

  for (let i = 0; i < availableDays; i++) {
    const weekDay = await getWeekDayFromUrl(page);
    const preference = preferences[weekDay as WeekDay];

    const result = await makeReservation(page, preference);
    dayResults.push({ weekDay, result });
    console.log(result.message);

    if (i === availableDays - 1) break;

    // The gym only opens reservations a few days ahead. Past that horizon the
    // calendar's "next" control no longer advances the date, so stop instead
    // of re-processing — and re-booking — the same last day.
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

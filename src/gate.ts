// Decides, at the start of every run, whether this run should book now, wait
// for the booking window, or stop straight away. Runs with plain `node` (type
// stripping) before anything is installed, so it has no imports beyond Node.
//
// Why: GitHub starts scheduled runs late — hours late, and more each month — so
// the workflow fires every two hours and only the run that lands in the
// approach window (up to APPROACH before BOOKING_TIME, or up to GRACE after it)
// carries on. That run logs in a few minutes early and books on the second.
import { appendFileSync } from 'node:fs';

export const TIME_ZONE = 'Europe/Madrid';
export const DEFAULT_BOOKING_TIME = '22:30';
export const APPROACH_MS = 5 * 60 * 60 * 1000; // a GitHub job can't run past 6h
export const GRACE_MS = 10 * 60 * 1000;

const WEEKDAYS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];

export interface GateInput {
  now: Date;
  event: string; // github.event_name
  waitForWindow?: boolean; // manual runs only
  bookingTime?: string;
  frequency?: string;
  weekday?: string;
}

export interface GateResult {
  proceed: boolean;
  // Epoch ms of the booking moment to wait for; null means book right away.
  waitUntil: number | null;
  bookingTime: string;
  notes: string[];
}

// Calendar date and wall time in Madrid for an instant.
export function madridParts(at: Date): {
  date: string;
  weekday: string;
  time: string;
} {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'long',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? '';
  return {
    date: get('year') + '-' + get('month') + '-' + get('day'),
    weekday: get('weekday').toLowerCase(),
    time: get('hour') + ':' + get('minute'),
  };
}

// Epoch ms of HH:MM on a Madrid calendar date (DST included).
export function madridEpoch(date: string, time: string): number {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const asUtc = Date.UTC(y, mo - 1, d, h, mi);
  let guess = asUtc;
  // Two passes settle the offset even right next to a DST change.
  for (let i = 0; i < 2; i++) {
    const p = madridParts(new Date(guess));
    const [py, pmo, pd] = p.date.split('-').map(Number);
    const [ph, pmi] = p.time.split(':').map(Number);
    const shownAsUtc = Date.UTC(py, pmo - 1, pd, ph, pmi);
    guess += asUtc - shownAsUtc;
  }
  return guess;
}

function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function normalizeBookingTime(value: string | undefined): {
  time: string;
  note?: string;
} {
  const v = (value ?? '').trim();
  if (!v) return { time: DEFAULT_BOOKING_TIME };
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(v);
  if (!m) {
    return {
      time: DEFAULT_BOOKING_TIME,
      note:
        "Unknown BOOKING_TIME '" +
        v +
        "'; defaulted to " +
        DEFAULT_BOOKING_TIME +
        ' for this run.',
    };
  }
  return { time: m[1].padStart(2, '0') + ':' + m[2] };
}

function fmtMin(ms: number): string {
  const min = Math.round(Math.abs(ms) / 60000);
  return min >= 60
    ? Math.floor(min / 60) + 'h ' + (min % 60) + 'min'
    : min + ' min';
}

export function decide(input: GateInput): GateResult {
  const notes: string[] = [];
  const { time: bookingTime, note } = normalizeBookingTime(input.bookingTime);
  if (note) notes.push(note);

  let frequency = (input.frequency || 'daily').trim().toLowerCase();
  const weekday = (input.weekday || 'sunday').trim().toLowerCase();
  if (frequency !== 'daily' && frequency !== 'weekly') {
    notes.push(
      "Unknown BOOKING_FREQUENCY '" +
        input.frequency +
        "'; defaulted to daily for this run."
    );
    frequency = 'daily';
  }
  if (frequency === 'weekly' && !WEEKDAYS.includes(weekday)) {
    notes.push(
      "Unknown BOOKING_WEEKDAY '" +
        input.weekday +
        "'; defaulted to daily for this run."
    );
    frequency = 'daily';
  }

  const nowMs = input.now.getTime();
  const manual = input.event === 'workflow_dispatch';

  if (manual && !input.waitForWindow) {
    notes.push(
      'Manual run — booking right away instead of waiting for ' +
        bookingTime +
        ' (Spain time).'
    );
    return { proceed: true, waitUntil: null, bookingTime, notes };
  }

  const today = madridParts(input.now).date;
  const windows = [-1, 0, 1].map(offset => {
    const date = addDays(today, offset);
    return { date, at: madridEpoch(date, bookingTime) };
  });

  if (manual) {
    // "Wait for BOOKING_TIME" from the Actions tab: the next booking time,
    // as long as one job can wait that long.
    const next = windows.find(w => w.at > nowMs);
    if (!next || next.at - nowMs > APPROACH_MS) {
      notes.push(
        'Manual run asked to wait for ' +
          bookingTime +
          ' (Spain time), but that is ' +
          (next ? fmtMin(next.at - nowMs) : 'too far') +
          ' away — more than one run can wait (5h). Start it closer to the time, or untick "wait".'
      );
      return { proceed: false, waitUntil: null, bookingTime, notes };
    }
    notes.push(
      'Manual run — will log in shortly before ' +
        bookingTime +
        ' (Spain time) and book on the second, in ' +
        fmtMin(next.at - nowMs) +
        '.'
    );
    return { proceed: true, waitUntil: next.at, bookingTime, notes };
  }

  const current = windows.find(
    w => nowMs >= w.at - APPROACH_MS && nowMs <= w.at + GRACE_MS
  );
  if (!current) {
    const next = windows.find(w => w.at > nowMs);
    notes.push(
      'Next booking at ' +
        bookingTime +
        ' (Spain time)' +
        (next ? ', in ' + fmtMin(next.at - nowMs) : '') +
        ' — too early for this run, so it stops here. A later run will book.'
    );
    return { proceed: false, waitUntil: null, bookingTime, notes };
  }

  // Weekly mode gates on the day the booking lands on.
  const landsOn = madridParts(new Date(current.at)).weekday;
  if (frequency === 'weekly' && landsOn !== weekday) {
    notes.push(
      'Weekly mode is set to ' +
        weekday +
        '; this booking window falls on ' +
        landsOn +
        ', so this run stops here.'
    );
    return { proceed: false, waitUntil: null, bookingTime, notes };
  }

  if (current.at > nowMs) {
    notes.push(
      'Will log in shortly before ' +
        bookingTime +
        ' (Spain time) and book on the second, in ' +
        fmtMin(current.at - nowMs) +
        '.'
    );
    return { proceed: true, waitUntil: current.at, bookingTime, notes };
  }
  notes.push(
    'Booking window opened ' +
      fmtMin(nowMs - current.at) +
      ' ago (' +
      bookingTime +
      ', Spain time) — booking right away.'
  );
  return { proceed: true, waitUntil: null, bookingTime, notes };
}

function main() {
  const env = process.env;
  const result = decide({
    now: new Date(),
    event: env.EVENT_NAME ?? '',
    waitForWindow: env.WAIT_FOR_WINDOW === 'true',
    bookingTime: env.BOOKING_TIME,
    frequency: env.BOOKING_FREQUENCY,
    weekday: env.BOOKING_WEEKDAY,
  });
  for (const n of result.notes) console.log(n);
  const out = [
    'proceed=' + result.proceed,
    'wait_until=' +
      (result.waitUntil === null ? '' : Math.floor(result.waitUntil / 1000)),
    'booking_time=' + result.bookingTime,
  ];
  console.log(out.join('\n'));
  if (env.GITHUB_OUTPUT)
    appendFileSync(env.GITHUB_OUTPUT, out.join('\n') + '\n');
  if (env.GITHUB_STEP_SUMMARY)
    appendFileSync(env.GITHUB_STEP_SUMMARY, result.notes.join('\n\n') + '\n');
}

if (process.argv[1]?.endsWith('gate.ts')) main();

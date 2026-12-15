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

export interface GateInput {
  now: Date;
  event: string; // github.event_name
  bookingTime?: string;
}

export interface GateResult {
  proceed: boolean;
  // Epoch ms of the booking moment to wait for; null means book right away.
  waitUntil: number | null;
  // Epoch ms of the opening this run is for (scheduled runs), so a run
  // queued behind another for the same opening can stop early.
  openingAt: number | null;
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
  const nowMs = input.now.getTime();

  // "Run workflow" from the Actions tab: book whatever is open, right now.
  if (input.event === 'workflow_dispatch') {
    notes.push('Manual run — booking right away.');
    return {
      proceed: true,
      waitUntil: null,
      openingAt: null,
      bookingTime,
      notes,
    };
  }

  const today = madridParts(input.now).date;
  const windows = [-1, 0, 1].map(offset => {
    const date = addDays(today, offset);
    return { date, at: madridEpoch(date, bookingTime) };
  });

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
    return {
      proceed: false,
      waitUntil: null,
      openingAt: null,
      bookingTime,
      notes,
    };
  }

  if (current.at > nowMs) {
    notes.push(
      'Will log in shortly before ' +
        bookingTime +
        ' (Spain time) and book on the second, in ' +
        fmtMin(current.at - nowMs) +
        '.'
    );
    return {
      proceed: true,
      waitUntil: current.at,
      openingAt: current.at,
      bookingTime,
      notes,
    };
  }
  notes.push(
    'Booking window opened ' +
      fmtMin(nowMs - current.at) +
      ' ago (' +
      bookingTime +
      ', Spain time) — booking right away.'
  );
  return {
    proceed: true,
    waitUntil: null,
    openingAt: current.at,
    bookingTime,
    notes,
  };
}

function main() {
  const env = process.env;
  const result = decide({
    now: new Date(),
    event: env.EVENT_NAME ?? '',
    bookingTime: env.BOOKING_TIME,
  });
  for (const n of result.notes) console.log(n);
  const secs = (ms: number | null) =>
    ms === null ? '' : String(Math.floor(ms / 1000));
  const out = [
    'proceed=' + result.proceed,
    'wait_until=' + secs(result.waitUntil),
    'opening_at=' + secs(result.openingAt),
    'booking_time=' + result.bookingTime,
  ];
  console.log(out.join('\n'));
  if (env.GITHUB_OUTPUT)
    appendFileSync(env.GITHUB_OUTPUT, out.join('\n') + '\n');
  if (env.GITHUB_STEP_SUMMARY)
    appendFileSync(env.GITHUB_STEP_SUMMARY, result.notes.join('\n\n') + '\n');
}

if (process.argv[1]?.endsWith('gate.ts')) main();

// Decides, at the start of every run, whether this run should book now, wait
// for the opening, or stop straight away. Runs with plain `node` (type
// stripping) before anything is installed, so it has no imports beyond Node.
//
// Why: GitHub starts scheduled runs late — hours late, and more each month — so
// the workflow fires every two hours and only the run that lands in the
// approach window (up to APPROACH before the gym opens bookings, or up to
// GRACE after) carries on. That run logs in a few minutes early and books on
// the second.
//
// When the gym opens bookings is not a setting: AutoWOD learns it from
// WODBuster's own countdown (SegundosHastaPublicacion) every time it is logged
// in, and keeps it in booking-state.json (Actions cache) for this gate. With
// nothing learned yet (first run, or the cache expired after 7 days unused) the
// run goes ahead, logs in, learns it, and waits for it when it's close.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';

export const TIME_ZONE = 'Europe/Madrid';
export const APPROACH_MS = 5 * 60 * 60 * 1000; // a GitHub job can't run past 6h
export const GRACE_MS = 10 * 60 * 1000;
// With nothing learned, at most one run tries to learn every this long, so a
// wrong password or broken settings can't log in (or fail) every two hours.
export const LEARN_RETRY_MS = 6 * 60 * 60 * 1000;
// A countdown further away than this is not believed.
export const MAX_COUNTDOWN_MS = 8 * 24 * 60 * 60 * 1000;
export const STATE_FILE = 'booking-state.json';

// When the gym opens bookings, Spain time, by the weekday it opens on
// (e.g. { tuesday: '22:30' }); `last` is the most recent one seen, used for
// weekdays not seen yet.
export interface LearnedOpening {
  byWeekday: Record<string, string>;
  last: string; // HH:MM
  learnedAt: number; // epoch ms
}

export interface GateInput {
  now: Date;
  event: string; // github.event_name
  opening?: LearnedOpening | null;
  learnAttemptAt?: number | null;
  // Chosen days still unbooked after WODBuster asked to try again.
  retry?: string[] | null;
}

export interface GateResult {
  proceed: boolean;
  // Epoch ms of the booking moment to wait for; null means book right away.
  waitUntil: number | null;
  // Epoch ms of the opening this run is for (scheduled runs), so a run
  // queued behind another for the same opening can stop early.
  openingAt: number | null;
  notes: string[];
}

const MADRID = new Intl.DateTimeFormat('en-GB', {
  timeZone: TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  weekday: 'long',
  hourCycle: 'h23',
});

const WEEKDAYS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];

// Weekday of a calendar date (YYYY-MM-DD).
export function weekdayOf(date: string): string {
  return WEEKDAYS[new Date(date + 'T00:00:00Z').getUTCDay()];
}

// Calendar date and wall time in Madrid for an instant.
export function madridParts(at: Date): {
  date: string;
  weekday: string;
  time: string;
} {
  const parts = MADRID.formatToParts(at);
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

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function retryDates(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.filter(
        (d): d is string => typeof d === 'string' && ISO_DATE.test(d)
      )
    ),
  ].sort();
}

// Reads the learned opening (and the last attempt to learn it) from the
// state file's JSON. Anything malformed counts as nothing learned.
export function readGateState(json: string | null): {
  opening: LearnedOpening | null;
  learnAttemptAt: number | null;
  retry: string[];
} {
  let raw: Record<string, unknown> = {};
  try {
    raw = json ? JSON.parse(json) : {};
  } catch {
    raw = {};
  }
  const attempt =
    typeof raw.learnAttemptAt === 'number' ? raw.learnAttemptAt : null;
  return {
    opening: parseOpening(raw.opening),
    learnAttemptAt: attempt,
    retry: retryDates(raw.retry),
  };
}

export function parseOpening(value: unknown): LearnedOpening | null {
  if (!value || typeof value !== 'object') return null;
  const o = value as Record<string, unknown>;
  if (typeof o.last !== 'string' || !HHMM.test(o.last)) return null;
  const byWeekday: Record<string, string> = {};
  if (o.byWeekday && typeof o.byWeekday === 'object') {
    for (const [k, v] of Object.entries(o.byWeekday)) {
      if (typeof v === 'string' && HHMM.test(v)) byWeekday[k] = v;
    }
  }
  return {
    byWeekday,
    last: o.last,
    learnedAt: typeof o.learnedAt === 'number' ? o.learnedAt : 0,
  };
}

// Folds one observed opening moment (now + WODBuster's countdown) into what
// was learned. Returns null for a moment that isn't believable. If the gym
// moved an opening it already had (say 22:30 -> 21:00), every weekday that
// had the old time moves too: gyms change their opening time for all days.
export function learnOpening(
  prev: LearnedOpening | null | undefined,
  opensAt: number,
  nowMs: number
): LearnedOpening | null {
  if (!Number.isFinite(opensAt)) return null;
  if (opensAt <= nowMs || opensAt - nowMs > MAX_COUNTDOWN_MS) return null;
  // The countdown comes in whole seconds: round to the nearest minute.
  const rounded = new Date(Math.round(opensAt / 60000) * 60000);
  const { weekday, time } = madridParts(rounded);
  const byWeekday = { ...(prev?.byWeekday ?? {}) };
  const before = byWeekday[weekday];
  if (before && before !== time) {
    for (const k of Object.keys(byWeekday))
      if (byWeekday[k] === before) byWeekday[k] = time;
  }
  byWeekday[weekday] = time;
  return { byWeekday, last: time, learnedAt: nowMs };
}

export function openingTimeFor(opening: LearnedOpening, weekday: string) {
  return opening.byWeekday[weekday] ?? opening.last;
}

function fmtMin(ms: number): string {
  const min = Math.round(Math.abs(ms) / 60000);
  return min >= 60
    ? Math.floor(min / 60) + 'h ' + (min % 60) + 'min'
    : min + ' min';
}

export function decide(input: GateInput): GateResult {
  const notes: string[] = [];
  const nowMs = input.now.getTime();
  const none = { waitUntil: null, openingAt: null, notes };

  // "Run workflow" from the Actions tab: book whatever is open, right now.
  if (input.event === 'workflow_dispatch') {
    notes.push(
      'Manual run — booking right away. ' +
        (input.opening
          ? 'Your gym opens bookings at ' +
            input.opening.last +
            ' (Spain time), as learned from WODBuster.'
          : "AutoWOD doesn't know yet when your gym opens bookings; this run will find out.")
    );
    return { proceed: true, ...none };
  }

  const today = madridParts(input.now).date;
  const pending = (input.retry ?? []).filter(d => d >= today);
  // A class that was open but not booked after a try-again refusal: recover
  // it now. Waiting for the next opening would leave it unbooked all day.
  // The booking pass still waits for tonight's opening when that is close.
  if (pending.length > 0) {
    notes.push(
      'A class is still unbooked after WODBuster asked to try again (' +
        pending.join(', ') +
        ') — booking right away. Later runs stay idle once every chosen open day is booked.'
    );
    return { proceed: true, ...none };
  }

  const opening = input.opening;
  if (!opening) {
    const last = input.learnAttemptAt ?? null;
    if (last !== null && nowMs - last < LEARN_RETRY_MS && nowMs >= last) {
      notes.push(
        "AutoWOD doesn't know yet when your gym opens bookings, and a run tried to find out " +
          fmtMin(nowMs - last) +
          ' ago — the next try is in ' +
          fmtMin(last + LEARN_RETRY_MS - nowMs) +
          '. Check that run if this keeps happening.'
      );
      return { proceed: false, ...none };
    }
    notes.push(
      "AutoWOD doesn't know yet when your gym opens bookings: this run logs in, books what's open and reads the opening time from WODBuster (and waits for it if it's within 5 hours)."
    );
    return { proceed: true, ...none };
  }

  const windows = [-1, 0, 1].map(offset => {
    const date = addDays(today, offset);
    const time = openingTimeFor(opening, weekdayOf(date));
    return { date, time, at: madridEpoch(date, time) };
  });

  const current = windows.find(
    w => nowMs >= w.at - APPROACH_MS && nowMs <= w.at + GRACE_MS
  );
  if (!current) {
    const next = windows.find(w => w.at > nowMs);
    notes.push(
      (next
        ? 'Next opening at ' +
          next.time +
          ' (Spain time), in ' +
          fmtMin(next.at - nowMs)
        : 'No opening in the next hours') +
        ' — too early for this run, so it stops here. A later run will book.'
    );
    return { proceed: false, ...none };
  }

  if (current.at > nowMs) {
    notes.push(
      'Will log in shortly before ' +
        current.time +
        ' (Spain time, when your gym opens bookings) and book on the second, in ' +
        fmtMin(current.at - nowMs) +
        '.'
    );
    return {
      proceed: true,
      waitUntil: current.at,
      openingAt: current.at,
      notes,
    };
  }
  notes.push(
    'Bookings opened ' +
      fmtMin(nowMs - current.at) +
      ' ago (' +
      current.time +
      ', Spain time) — booking right away.'
  );
  return { proceed: true, waitUntil: null, openingAt: current.at, notes };
}

function main() {
  const env = process.env;
  const state = readGateState(
    existsSync(STATE_FILE) ? readFileSync(STATE_FILE, 'utf-8') : null
  );
  const today = madridParts(new Date()).date;
  const result = decide({
    now: new Date(),
    event: env.EVENT_NAME ?? '',
    opening: state.opening,
    learnAttemptAt: state.learnAttemptAt,
    retry: state.retry.filter(d => d >= today),
  });
  for (const n of result.notes) console.log(n);
  const secs = (ms: number | null) =>
    ms === null ? '' : String(Math.floor(ms / 1000));
  const out = [
    'proceed=' + result.proceed,
    'wait_until=' + secs(result.waitUntil),
    'opening_at=' + secs(result.openingAt),
  ];
  console.log(out.join('\n'));
  if (env.GITHUB_OUTPUT)
    appendFileSync(env.GITHUB_OUTPUT, out.join('\n') + '\n');
  if (env.GITHUB_STEP_SUMMARY)
    appendFileSync(env.GITHUB_STEP_SUMMARY, result.notes.join('\n\n') + '\n');
}

if (process.argv[1]?.endsWith('gate.ts')) main();

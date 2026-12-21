// Reads and checks the user's settings (repository secrets and variables),
// so a typo fails the run with a message that says what to fix instead of
// quietly booking nothing — or the wrong class. No dependencies: pure
// functions over an env object, easy to test.
import { DayPreference, ReservationPreferences, WeekDay } from './types';

export const WEEK: WeekDay[] = [
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
];

// How many days ahead AutoWOD looks, at most. It stops much earlier, at the
// first chosen day that isn't open yet (gyms open bookings 1-7 days ahead);
// the cap only bounds the scan for a gym that publishes weeks ahead. Three
// weeks covers every gym we know of and is at most ~21 quick calls.
export const SCAN_DAYS = 21;

// Settings earlier versions read and AutoWOD 3 ignores. The workflow passes
// the names of the ones still set in OBSOLETE_SETTINGS (never their values).
export const OBSOLETE_SETTINGS = [
  'AVAILABLE_DAYS',
  'BOOKING_TIME',
  'BOOKING_FREQUENCY',
  'BOOKING_WEEKDAY',
];

const WHERE_VARIABLES =
  'Settings → Secrets and variables → Actions → Variables tab';
const WHERE_SECRETS =
  'Settings → Secrets and variables → Actions → Secrets tab';

// "18:30", "18.30", "18h30", "18H30", "18:30h", "9:00", "9", "18h" -> "HH:MM".
// Anything else (12-hour times, "18,30", "1830"…) -> null.
export function normalizeClockTime(raw: string): string | null {
  const v = raw.trim().toLowerCase().replace(/\s+/g, '');
  const m = /^(\d{1,2})(?:[:.h](\d{2}))?h?$/.exec(v);
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = m[2] === undefined ? 0 : Number(m[2]);
  if (hour > 23 || minute > 59) return null;
  return String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0');
}

export function parseDaySetting(
  name: string,
  raw: string
): { preference: DayPreference } | { error: string } {
  const value = raw.trim();
  const bar = value.indexOf('|');
  const timePart = bar === -1 ? value : value.slice(0, bar);
  const classPart = bar === -1 ? '' : value.slice(bar + 1).trim();
  const time = normalizeClockTime(timePart);
  if (!time) {
    return {
      error:
        name +
        ' is "' +
        value +
        '", which isn\'t a time AutoWOD understands. Use the 24-hour clock, for example ' +
        name +
        ' = 18:30 (or 18:30|WOD to pick a class by name).',
    };
  }
  return { preference: { time, className: classPart || null, raw: value } };
}

export interface Settings {
  email: string;
  password: string;
  twoCaptchaApiKey: string;
  days: ReservationPreferences;
  invalid: Partial<Record<WeekDay, string>>; // day values it couldn't read
  errors: string[]; // the run can't go on: fails red
  obsolete: string[]; // old settings still set: a warning only
}

type Env = Record<string, string | undefined>;

export function loadSettings(env: Env): Settings {
  const errors: string[] = [];
  const email = (env.EMAIL ?? '').trim();
  const password = env.PASSWORD ?? '';
  const twoCaptchaApiKey = (env.TWO_CAPTCHA_API_KEY ?? '').trim();
  if (!email)
    errors.push(
      'The EMAIL secret is missing: add your WODBuster email under ' +
        WHERE_SECRETS +
        '.'
    );
  if (!password)
    errors.push(
      'The PASSWORD secret is missing: add your WODBuster password under ' +
        WHERE_SECRETS +
        '.'
    );
  if (!twoCaptchaApiKey)
    errors.push(
      'The TWO_CAPTCHA_API_KEY secret is missing: add your 2Captcha API key under ' +
        WHERE_SECRETS +
        '. Create an account at https://2captcha.com, add a small balance, and copy the API key from your 2Captcha dashboard.'
    );

  const days = {} as ReservationPreferences;
  const invalid: Partial<Record<WeekDay, string>> = {};
  for (const day of WEEK) {
    const name = day.toUpperCase();
    const raw = env[name];
    days[day] = null;
    if (!raw || !raw.trim()) continue;
    const parsed = parseDaySetting(name, raw);
    if ('error' in parsed) {
      errors.push(parsed.error);
      invalid[day] = raw.trim();
    } else days[day] = parsed.preference;
  }
  const anyDay = WEEK.some(d => env[d.toUpperCase()]?.trim());
  if (!anyDay) {
    errors.push(
      'No class times are set, so there is nothing to book. Add at least one day as a variable (' +
        WHERE_VARIABLES +
        '), for example MONDAY = 18:30.'
    );
  }

  const listed = (env.OBSOLETE_SETTINGS ?? '').split(/[\s,]+/);
  const obsolete = OBSOLETE_SETTINGS.filter(
    n => listed.includes(n) || !!env[n]?.trim()
  );
  return { email, password, twoCaptchaApiKey, days, invalid, errors, obsolete };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// The "Your settings" block for the job summary (and the log). Secrets are
// only ever shown as set / missing.
export function describeSettings(settings: Settings): string {
  const rows = WEEK.map(day => {
    const p = settings.days[day];
    const bad = settings.invalid[day];
    if (bad) return '| ' + cap(day) + ' | ❌ ' + bad + ' (not a time) | |';
    if (!p) return '| ' + cap(day) + ' | — | |';
    const typed = p.raw.split('|')[0].trim();
    const time =
      typed === p.time ? p.time : p.time + ' (you wrote ' + typed + ')';
    return (
      '| ' + cap(day) + ' | ' + time + ' | ' + (p.className ?? 'any') + ' |'
    );
  });
  const secret = (v: string) => (v ? '✅ set' : '❌ missing');
  const lines = [
    '## ⚙️ Your settings',
    '',
    '| Day | Time (Spain) | Class |',
    '|-----|--------------|-------|',
    ...rows,
    '',
    'EMAIL: ' +
      secret(settings.email) +
      ' · PASSWORD: ' +
      secret(settings.password) +
      ' · TWO_CAPTCHA_API_KEY: ' +
      secret(settings.twoCaptchaApiKey),
    '',
  ];
  if (settings.errors.length > 0) {
    lines.push('### ❌ Fix these settings', '');
    for (const e of settings.errors) lines.push('- ' + e);
    lines.push('');
  }
  if (settings.obsolete.length > 0) {
    lines.push(
      '> ⚠️ AutoWOD no longer uses ' +
        settings.obsolete.join(', ') +
        '. You can delete ' +
        (settings.obsolete.length === 1 ? 'it' : 'them') +
        ' from Settings → Secrets and variables → Actions.',
      ''
    );
  }
  return lines.join('\n');
}

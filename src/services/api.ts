import { Page } from 'puppeteer-core';
import {
  ButtonText,
  ReservationPreferences,
  ReservationResult,
  WeekDay,
} from '../types';
import { availableDays } from '../config';
import { gymToday } from './date';
import { ChallengeError } from './cloudflare';
import { goToReservations, parsePreferenceValue } from './reservation';
import {
  POLL_EVERY_MS,
  POLL_FOR_MS,
  POLL_LEAD_MS,
  madridClock,
  orderDates,
  planOpening,
  sleep,
  sleepUntil,
} from './timing';

// Books through the same JSON handlers WODBuster's own reservations page
// calls, from inside the logged-in page (so the request carries the session
// and any Cloudflare clearance cookie, exactly like the site's own script).
// No page navigation, no buttons to find.
//
//   LoadClass.ashx?ticks=<day>                    a day's classes
//   Calendario_Inscribir.ashx?id=<class>&ticks=   book
//   Calendario_Avisar.ashx?id=<class>&ticks=      join the waiting list
//
// ticks = unix seconds of the day's 00:00 UTC (same as reservas.aspx?t=).

export class ApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ApiError';
  }
}

interface WireValor {
  TipoEstado?: string;
  Valor?: {
    Id?: number;
    Nombre?: string;
    HoraComienzo?: string;
    Plazas?: number;
    AtletasEntrenando?: unknown[];
  };
}

export interface WireDay {
  Data?: Array<{
    Hora?: string;
    Valores?: WireValor[] | Record<string, WireValor>;
  }> | null;
  SegundosHastaPublicacion?: number;
  PrimeraHoraPublicacion?: string;
}

interface WireAction {
  Res?: { EsCorrecto?: boolean; ErrorMsg?: string; Error?: string };
  EsCorrecto?: boolean;
  ErrorMsg?: string;
  Error?: string;
}

export interface ApiClass {
  id: number;
  name: string;
  start: string; // HH:MM
  rawState: string;
  capacity: number | null;
  booked: number | null;
}

// "9:00", "09:00:00" -> "09:00"
export function normalizeTime(value: string | undefined | null): string {
  const m = /^\s*(\d{1,2}):(\d{2})/.exec(value ?? '');
  return m ? m[1].padStart(2, '0') + ':' + m[2] : '';
}

export function parseDay(day: WireDay): ApiClass[] {
  const classes: ApiClass[] = [];
  for (const block of day.Data ?? []) {
    const valores = Array.isArray(block.Valores)
      ? block.Valores
      : Object.values(block.Valores ?? {});
    for (const v of valores) {
      const valor = v?.Valor ?? {};
      classes.push({
        id: Number(valor.Id),
        name: (valor.Nombre ?? '').trim(),
        start: normalizeTime(valor.HoraComienzo) || normalizeTime(block.Hora),
        rawState: (v?.TipoEstado ?? '').trim(),
        capacity: typeof valor.Plazas === 'number' ? valor.Plazas : null,
        booked: Array.isArray(valor.AtletasEntrenando)
          ? valor.AtletasEntrenando.length
          : null,
      });
    }
  }
  return classes;
}

// WODBuster's TipoEstado mapped onto the button the page would show, so the
// rest of AutoWOD (state file, summary) keeps working unchanged.
export function stateToButton(rawState: string): ButtonText | null {
  switch (rawState.toLowerCase()) {
    case 'inscribible':
      return 'Entrenar';
    case 'avisable':
      return 'Avisar';
    case 'borrable':
      return 'Borrar';
    case 'cambiable':
      return 'Cambiar';
    case 'finalizada':
    case 'finalizado':
      return 'Finalizada';
    case 'avisado':
    case 'noavisable':
    case 'desavisable':
      return 'No avisar';
    default:
      return null;
  }
}

export function pickClass(
  classes: ApiClass[],
  time: string,
  className: string | null
): { match: ApiClass | null; note?: string } {
  const atTime = classes.filter(c => c.start === normalizeTime(time));
  if (atTime.length === 0) return { match: null };
  if (!className) return { match: atTime[0] };
  const wanted = className.toLowerCase();
  const named = atTime.find(c => c.name.toLowerCase().includes(wanted));
  if (named) return { match: named };
  return {
    match: atTime[0],
    note:
      '⚠️ Class "' +
      className +
      '" not found at ' +
      time +
      ' — using "' +
      atTime[0].name +
      '"',
  };
}

const WEEKDAYS: WeekDay[] = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
];

interface FetchResult {
  status: number;
  contentType: string;
  mitigated: string | null;
  finalUrl: string;
  body: string;
}

async function pageGet(page: Page, path: string): Promise<FetchResult> {
  return page.evaluate(async (p: string) => {
    const r = await fetch(p, {
      credentials: 'include',
      cache: 'no-store',
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
        Accept: 'application/json, text/javascript, */*; q=0.01',
      },
    });
    return {
      status: r.status,
      contentType: r.headers.get('content-type') ?? '',
      mitigated: r.headers.get('cf-mitigated'),
      finalUrl: r.url,
      body: await r.text(),
    };
  }, path);
}

// Part of the ApiError message when the handler answered something other
// than JSON (an error page, a block page Cloudflare didn't label…).
const NOT_JSON = 'did not answer JSON';

// Calls a handler and returns its JSON, or throws ChallengeError when
// Cloudflare answered instead of WODBuster.
async function callHandler<T>(
  page: Page,
  origin: string,
  path: string
): Promise<T> {
  let res: FetchResult;
  try {
    res = await pageGet(page, origin + '/athlete/handlers/' + path);
  } catch (e) {
    throw new ApiError(
      'request to ' +
        path.split('?')[0] +
        ' failed: ' +
        (e instanceof Error ? e.message : String(e))
    );
  }
  const head = res.body.slice(0, 4000).toLowerCase();
  const name = path.split('?')[0];
  if (
    res.mitigated ||
    /<title>\s*(un momento|just a moment|attention required)/.test(head) ||
    head.includes('challenge-platform/h/')
  ) {
    throw new ChallengeError(
      'Cloudflare answered ' +
        name +
        ' with a challenge (HTTP ' +
        res.status +
        (res.mitigated ? ', cf-mitigated: ' + res.mitigated : '') +
        ')'
    );
  }
  if (new URL(res.finalUrl).pathname.toLowerCase().includes('/account/login')) {
    throw new ApiError(
      name + ' sent us to the login page — the session is not valid'
    );
  }
  if (res.status !== 200) {
    throw new ApiError(name + ' answered HTTP ' + res.status);
  }
  try {
    return JSON.parse(res.body) as T;
  } catch {
    const title = /<title>([^<]*)<\/title>/i.exec(res.body)?.[1]?.trim();
    throw new ApiError(
      name +
        ' ' +
        NOT_JSON +
        ' (' +
        (res.contentType || 'no content type') +
        (title ? ', page title "' + title + '"' : '') +
        ')'
    );
  }
}

export async function bookDayViaApi(
  page: Page,
  origin: string,
  day: Date,
  preference: string | null,
  prefetched?: WireDay
): Promise<{ result: ReservationResult; open: boolean }> {
  const weekDay = WEEKDAYS[day.getUTCDay()];
  const date = day.toISOString().split('T')[0];
  const { time, className } = parsePreferenceValue(preference);
  const label = weekDay.charAt(0).toUpperCase() + weekDay.slice(1) + ' ' + date;

  if (!time) {
    return {
      result: {
        success: false,
        message: '📅 No time scheduled for ' + weekDay + 's',
        weekDay,
        date,
      },
      open: true,
    };
  }

  const ticks = Math.floor(day.getTime() / 1000);
  const schedule = prefetched ?? (await loadDay(page, origin, day));
  const classes = parseDay(schedule);

  if (classes.length === 0) {
    const opensIn = schedule.SegundosHastaPublicacion ?? 0;
    return {
      result: {
        success: false,
        message:
          '🔒 ' +
          label +
          ' is not open for booking yet' +
          (opensIn > 0
            ? ' (opens in ' + Math.round(opensIn / 60) + ' min)'
            : ''),
        weekDay,
        date,
        time,
      },
      open: false,
    };
  }

  const { match, note } = pickClass(classes, time, className);
  if (note) console.log(note);
  if (!match) {
    const there = classes
      .map(c => c.start + ' ' + c.name + ' (' + c.rawState + ')')
      .join(', ');
    return {
      result: {
        success: false,
        message:
          '🔍 No class at ' + time + ' on ' + label + ' — the day has ' + there,
        weekDay,
        time,
      },
      open: true,
    };
  }

  const state = stateToButton(match.rawState);
  const what = label + ' ' + match.start + ' ' + match.name;
  const places =
    match.capacity !== null && match.booked !== null
      ? ' [' + match.booked + '/' + match.capacity + ']'
      : '';
  const result: ReservationResult = {
    success: false,
    message: '',
    weekDay,
    date,
    time,
    state: state ?? undefined,
  };

  if (state === 'Entrenar' || state === 'Avisar') {
    const handler =
      state === 'Entrenar'
        ? 'Calendario_Inscribir.ashx'
        : 'Calendario_Avisar.ashx';
    console.log(
      '📤 ' +
        what +
        places +
        ' — sending the ' +
        (state === 'Entrenar' ? 'booking' : 'waiting-list') +
        ' request at ' +
        madridClock(Date.now())
    );
    const answer = await callHandler<WireAction>(
      page,
      origin,
      handler + '?id=' + match.id + '&ticks=' + ticks + '&connectionId='
    );
    const res = answer.Res ?? answer;
    const msg = (res.ErrorMsg || res.Error || '').trim();
    if (res.EsCorrecto) {
      result.success = true;
      result.message =
        state === 'Entrenar'
          ? '✅ ' + what + ' - Successfully booked! 💪'
          : '⏳ ' + what + ' - Added to waiting list. Fingers crossed! 🤞';
    } else if (
      /ya estabas|ya estás|ya estas|apuntado a esta clase/i.test(msg)
    ) {
      result.state = 'Borrar';
      result.message = 'ℹ️ ' + what + " - You're already booked";
    } else {
      result.message =
        '❌ ' +
        what +
        places +
        ' - WODBuster refused: ' +
        (msg || 'no reason given');
    }
    return { result, open: true };
  }

  switch (state) {
    case 'Borrar':
      result.message = 'ℹ️ ' + what + " - You're already booked";
      break;
    case 'Cambiar':
      result.message =
        '⚠️ ' + what + " - You're already booked for a different time slot";
      break;
    case 'Finalizada':
      result.message = '❌ ' + what + ' - This class has already finished';
      break;
    case 'No avisar':
      result.message = 'ℹ️ ' + what + " - You're already on the waiting list";
      break;
    default:
      result.message =
        '⚠️ ' +
        what +
        places +
        ' - Unrecognised state "' +
        match.rawState +
        '" — not booked';
  }
  return { result, open: true };
}

export function loadDay(
  page: Page,
  origin: string,
  day: Date
): Promise<WireDay> {
  return callHandler<WireDay>(
    page,
    origin,
    'LoadClass.ashx?ticks=' + Math.floor(day.getTime() / 1000)
  );
}

function isoDate(day: Date): string {
  return day.toISOString().split('T')[0];
}

function windowDays(): Array<{ day: Date; date: string; weekDay: WeekDay }> {
  const days = [];
  for (let i = 0; i < availableDays; i++) {
    const day = gymToday();
    day.setUTCDate(day.getUTCDate() + i);
    days.push({ day, date: isoDate(day), weekDay: WEEKDAYS[day.getUTCDay()] });
  }
  return days;
}

// Calls a handler; if Cloudflare challenges it, lets the check clear on the
// reservations page once and tries again.
async function withClearance<T>(
  page: Page,
  call: () => Promise<T>
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (!(error instanceof ChallengeError)) throw error;
    console.log(
      '🛡️ ' +
        error.message +
        ' — letting the check clear on the reservations page.'
    );
    if (!(await goToReservations(page))) {
      throw new Error(
        'Cloudflare security check did not clear: WODBuster blocks this runner'
      );
    }
    return call();
  }
}

// Gets the session through Cloudflare before it matters: one harmless
// LoadClass call, clearing the check on the reservations page if needed.
export async function ensureApiAccess(page: Page): Promise<void> {
  const origin = new URL(page.url()).origin;
  await withClearance(page, () => loadDay(page, origin, gymToday()));
  console.log(
    "✅ WODBuster's booking API is reachable — session and Cloudflare clearance ready."
  );
}

export interface Opening {
  date: string | null; // the configured day that opened, if any
  schedule?: WireDay; // its classes, already fetched
}

// Waits, logged in, for the next configured day to open, and returns the
// moment it does. Syncs with WODBuster's own countdown when it agrees with
// BOOKING_TIME, refreshes it (and the session) every minute, and from just
// before the second asks every POLL_EVERY_MS until the classes show up.
// The checks never try to clear a Cloudflare challenge themselves: if one
// (or any other answer that isn't WODBuster's JSON) comes back, checking
// stops and the booking step takes over, which can clear it.
export async function waitForOpening(
  page: Page,
  preferences: ReservationPreferences,
  opts: { waitUntil: number; covered: Set<string> }
): Promise<Opening> {
  const origin = new URL(page.url()).origin;
  let target: { day: Date; date: string } | null = null;
  let seconds: number | undefined;
  for (const d of windowDays()) {
    if (!preferences[d.weekDay] || opts.covered.has(d.date)) continue;
    const schedule = await withClearance(page, () =>
      loadDay(page, origin, d.day)
    );
    if (parseDay(schedule).length === 0) {
      target = d;
      seconds = schedule.SegundosHastaPublicacion;
      break;
    }
  }
  if (!target) {
    console.log(
      '📭 No configured day is still waiting to open — booking right away.'
    );
    return { date: null };
  }
  const day = target.day;
  const date = target.date;

  let plan = planOpening(Date.now(), opts.waitUntil, seconds);
  const describe = () =>
    '⏱️ ' +
    date +
    ' opens at ' +
    madridClock(plan.targetMs) +
    ' (Spain time, ' +
    (plan.synced
      ? "WODBuster's countdown"
      : 'BOOKING_TIME — WODBuster says ' +
        (seconds ? Math.round(seconds / 60) + ' min' : 'nothing')) +
    ')';
  console.log(describe());

  while (plan.targetMs - Date.now() > 75 * 1000) {
    await sleep(Math.min(60 * 1000, plan.targetMs - Date.now() - 70 * 1000));
    const schedule = await withClearance(page, () =>
      loadDay(page, origin, day)
    ).catch(e => {
      console.log(
        '⚠️ Refreshing the countdown failed (' +
          (e instanceof Error ? e.message : e) +
          ') — keeping the last one.'
      );
      return null;
    });
    if (!schedule) continue;
    if (parseDay(schedule).length > 0) {
      console.log(
        '🔓 ' + date + ' is already open (' + madridClock(Date.now()) + ').'
      );
      return { date, schedule };
    }
    seconds = schedule.SegundosHastaPublicacion;
    const before = plan.targetMs;
    plan = planOpening(Date.now(), opts.waitUntil, seconds);
    if (Math.abs(before - plan.targetMs) >= 1000) console.log(describe());
  }

  await sleepUntil(plan.targetMs - POLL_LEAD_MS);
  const deadline = plan.targetMs + POLL_FOR_MS;
  let polls = 0;
  while (Date.now() < deadline) {
    polls++;
    let schedule: WireDay | null = null;
    try {
      // Plain call, no withClearance: clearing a challenge means opening the
      // reservations page, which can take up to a minute — time we'd lose
      // right at the opening. The booking step handles clearance instead.
      schedule = await loadDay(page, origin, day);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (
        error instanceof ChallengeError ||
        (error instanceof ApiError && error.message.includes(NOT_JSON))
      ) {
        console.log(
          '🛡️ ' +
            message +
            ' while checking whether ' +
            date +
            ' had opened (check ' +
            polls +
            ') — stopping the checks and booking now; the booking step will deal with Cloudflare if needed.'
        );
        return { date };
      }
      // Anything else (a network hiccup, a 5xx…) — keep checking.
      console.log(
        '⚠️ Check ' +
          polls +
          ' for ' +
          date +
          ' failed (' +
          message +
          ') — checking again.'
      );
    }
    if (schedule && parseDay(schedule).length > 0) {
      console.log(
        '🔓 ' +
          date +
          ' opened — seen at ' +
          madridClock(Date.now()) +
          ' after ' +
          polls +
          ' checks.'
      );
      return { date, schedule };
    }
    await sleep(POLL_EVERY_MS);
  }
  console.log(
    '⚠️ ' +
      date +
      ' still not open ' +
      POLL_FOR_MS / 1000 +
      's after ' +
      madridClock(plan.targetMs) +
      ' — booking whatever is open.'
  );
  return { date };
}

// Books every configured day in the window through the handlers. Throws
// ChallengeError if Cloudflare blocks the very first call (nothing was
// attempted then), so the caller can let the check clear and try again.
export async function bookViaApi(
  page: Page,
  preferences: ReservationPreferences,
  opts: { covered?: Set<string>; first?: Opening } = {}
): Promise<Array<{ weekDay: string; result: ReservationResult }>> {
  const origin = new URL(page.url()).origin;
  const dayResults: Array<{ weekDay: string; result: ReservationResult }> = [];
  const covered = opts.covered ?? new Set<string>();
  const firstDate = opts.first?.date ?? null;

  const handled = windowDays().filter(
    d => preferences[d.weekDay] && covered.has(d.date)
  );
  if (handled.length > 0) {
    console.log(
      '⏭️ Already handled in an earlier run: ' +
        handled.map(d => d.date).join(', ')
    );
  }

  let stopped = false;
  for (const d of orderDates(windowDays(), firstDate)) {
    const isFirst = d.date === firstDate;
    if (stopped && !isFirst) continue;
    if (preferences[d.weekDay] && covered.has(d.date)) continue;
    const { result, open } = await bookDayViaApi(
      page,
      origin,
      d.day,
      preferences[d.weekDay],
      isFirst ? opts.first?.schedule : undefined
    );
    dayResults.push({ weekDay: d.weekDay, result });
    console.log(result.message);
    if (!open && !isFirst) {
      console.log('📆 Later days are not open yet either — stopping.');
      stopped = true;
    }
  }
  return dayResults;
}

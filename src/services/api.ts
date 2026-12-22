import { Page } from 'puppeteer-core';
import {
  ButtonText,
  DayPreference,
  ReservationPreferences,
  ReservationResult,
  WeekDay,
} from '../types';
import { SCAN_DAYS } from '../settings';
import { classHasStarted, gymToday } from './date';
import { ChallengeError } from './cloudflare';
import { goToReservations } from './reservation';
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

// First try plus this many reloads when WODBuster asks to try again.
export const BOOKING_RETRIES = 3;
export const BOOKING_RETRY_PAUSE_MS = 400;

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
  // Set when this athlete is on the waiting list. Some boxes then leave
  // TipoEstado empty instead of sending Avisado / NoAvisable.
  BorrableAviso?: boolean;
  Valor?: {
    // Numeric until mid-December 2026; some boxes now send an opaque
    // token that changes on every LoadClass. Keep it verbatim.
    Id?: number | string;
    Nombre?: string;
    HoraComienzo?: string;
    Plazas?: number;
    AtletasEntrenando?: unknown[];
    EstadoListaEspera?: { EnLista?: boolean };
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
  Res?: {
    EsCorrecto?: boolean;
    ErrorMsg?: string;
    Error?: string;
    Mensaje?: string;
    Message?: string;
  };
  EsCorrecto?: boolean;
  ErrorMsg?: string;
  Error?: string;
  Mensaje?: string;
  Message?: string;
  Data?: WireDay['Data'];
}

export interface ApiClass {
  id: string;
  name: string;
  start: string; // HH:MM
  rawState: string;
  waiting: boolean;
  capacity: number | null;
  booked: number | null;
}

// Valor.Id as WODBuster sent it: a positive integer, or an opaque token.
// Number("r1_…") is NaN, which must never be put on a booking URL.
export function parseClassId(value: unknown): string {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
    return String(value);
  }
  if (typeof value === 'string') {
    const id = value.trim();
    if (
      id &&
      id !== '0' &&
      id !== 'NaN' &&
      id !== 'undefined' &&
      id !== 'null'
    ) {
      return id;
    }
  }
  return '';
}

export function isValidClassId(id: string): boolean {
  return parseClassId(id) === id && id.length > 0;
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
      const rawState = (v?.TipoEstado ?? '').trim();
      classes.push({
        id: parseClassId(valor.Id),
        name: (valor.Nombre ?? '').trim(),
        start: normalizeTime(valor.HoraComienzo) || normalizeTime(block.Hora),
        rawState,
        waiting: isWaitlisted(v),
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

// WODBuster's handler answers in the language of the request; Chrome asks
// for the same language as the booking-button fallback.
export function isAlreadyBookedMessage(msg: string): boolean {
  return /ya estabas|ya estás|ya estas|apuntado a esta clase|already booked|already signed up/i.test(
    msg
  );
}

// Messages that tell the athlete to try again or reload, such as the
// calendar having been updated. Not a Cloudflare challenge: WODBuster
// answered JSON with EsCorrecto false.
export function isRetryableRefusal(msg: string): boolean {
  return /vuelve a intentarlo|try again|actualizado el calendario|calendar (has been |was )?updated|recarga la p[aá]gina|reload the page/i.test(
    msg
  );
}

export function isWaitlisted(entry: WireValor | undefined): boolean {
  if (!entry) return false;
  const state = (entry.TipoEstado ?? '').trim().toLowerCase();
  if (
    state === 'avisado' ||
    state === 'noavisable' ||
    state === 'desavisable'
  ) {
    return true;
  }
  if (entry.Valor?.EstadoListaEspera?.EnLista === true) return true;
  return entry.BorrableAviso === true && state === '';
}

function textField(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

// Booking answers usually carry Res.EsCorrecto. The waiting-list handler
// can answer with the refreshed day and no verdict at all.
export function actionVerdict(answer: WireAction): {
  ok: boolean | null;
  msg: string;
} {
  const res = answer.Res ?? answer;
  const msg =
    textField(res.ErrorMsg) ||
    textField(res.Error) ||
    textField(res.Mensaje) ||
    textField(res.Message) ||
    textField(answer.ErrorMsg) ||
    textField(answer.Error) ||
    textField(answer.Mensaje) ||
    textField(answer.Message);
  if (typeof res.EsCorrecto === 'boolean') return { ok: res.EsCorrecto, msg };
  if (typeof answer.EsCorrecto === 'boolean') {
    return { ok: answer.EsCorrecto, msg };
  }
  return { ok: null, msg };
}

// Safe summary of a handler answer: keys and verdict fields only. Athlete
// lists, cookies and class tokens stay out of the public run log.
export function describeActionAnswer(answer: unknown): string {
  if (!answer || typeof answer !== 'object') return 'non-object';
  const body = answer as Record<string, unknown>;
  const parts = ['keys=' + Object.keys(body).sort().join(',')];
  const res =
    body.Res && typeof body.Res === 'object'
      ? (body.Res as Record<string, unknown>)
      : null;
  if (res) {
    parts.push('Res.keys=' + Object.keys(res).sort().join(','));
    if ('EsCorrecto' in res)
      parts.push('Res.EsCorrecto=' + String(res.EsCorrecto));
    for (const field of ['ErrorMsg', 'Error', 'Mensaje', 'Message']) {
      const text = textField(res[field]);
      if (text) parts.push('Res.' + field + '=' + text);
    }
  } else if ('EsCorrecto' in body) {
    parts.push('EsCorrecto=' + String(body.EsCorrecto));
  }
  if (Array.isArray(body.Data)) parts.push('Data=' + body.Data.length);
  return parts.join(' ');
}

// Lower-case, no accents, single spaces: "Endurance " ~ "endurance".
export function looseText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

// The class to book at the chosen time. With a class name, only a class
// whose name contains it: never another class instead (a typo used to book
// whatever came first at that time). `others` lists what is on at that time.
export function pickClass(
  classes: ApiClass[],
  time: string,
  className: string | null
): { match: ApiClass | null; others: string[] } {
  const atTime = classes.filter(c => c.start === normalizeTime(time));
  const others = atTime.map(c => c.name);
  if (atTime.length === 0) return { match: null, others };
  if (!className) return { match: atTime[0], others };
  const wanted = looseText(className);
  const named = atTime.find(c => looseText(c.name).includes(wanted));
  return { match: named ?? null, others };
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
    /<title>\s*(just a moment|attention required)/.test(head) ||
    head.includes('challenge-platform/h/') ||
    head.includes('_cf_chl_opt') ||
    head.includes('cf-turnstile-response')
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
  preference: DayPreference,
  prefetched?: WireDay
): Promise<{ result: ReservationResult; open: boolean }> {
  const weekDay = WEEKDAYS[day.getUTCDay()];
  const date = day.toISOString().split('T')[0];
  const { time, className } = preference;
  const label = weekDay.charAt(0).toUpperCase() + weekDay.slice(1) + ' ' + date;

  const ticks = Math.floor(day.getTime() / 1000);
  let schedule = prefetched ?? (await loadDay(page, origin, day));
  let lastId: string | null = null;

  for (let attempt = 0; attempt <= BOOKING_RETRIES; attempt++) {
    if (attempt > 0) {
      await sleep(BOOKING_RETRY_PAUSE_MS);
      schedule = await loadDay(page, origin, day);
    }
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

    const { match, others } = pickClass(classes, time, className);
    if (!match) {
      const there = classes
        .map(c => c.start + ' ' + c.name + ' (' + c.rawState + ')')
        .join(', ');
      const problem =
        others.length > 0
          ? 'No "' +
            className +
            '" class at ' +
            time +
            ' on ' +
            label +
            ' — at ' +
            time +
            ' there is: ' +
            others.join(', ') +
            '. Nothing was booked: fix the class name in ' +
            weekDay.toUpperCase() +
            ', or leave just the time.'
          : 'No class at ' +
            time +
            ' on ' +
            label +
            '. Nothing was booked. That day has: ' +
            there;
      return {
        result: {
          success: false,
          message: '🔍 ' + problem,
          weekDay,
          date,
          time,
          problem,
        },
        open: true,
      };
    }

    if (lastId !== null && match.id !== lastId) {
      console.log(
        '🔁 ' +
          label +
          ' class id changed from ' +
          lastId +
          ' to ' +
          match.id +
          ' after reloading the day.'
      );
    }
    lastId = match.id;

    let state = match.waiting ? 'No avisar' : stateToButton(match.rawState);
    const what = label + ' ' + match.start + ' ' + match.name;
    const places =
      match.capacity !== null && match.booked !== null
        ? ' [' + match.booked + '/' + match.capacity + ']'
        : '';
    // After the class has started, WODBuster can report NoPuntuable (the
    // session is no longer scored) instead of Finalizada. That is a past
    // class, not a booking failure.
    if (
      !state &&
      match.rawState.toLowerCase() === 'nopuntuable' &&
      classHasStarted(date, match.start)
    ) {
      state = 'Finalizada';
    }
    const result: ReservationResult = {
      success: false,
      message: '',
      weekDay,
      date,
      time,
      state: state ?? undefined,
    };

    if (state === 'Entrenar' || state === 'Avisar') {
      if (!isValidClassId(match.id)) {
        result.problem =
          what +
          places +
          ' — WODBuster did not give a usable class id, so nothing was sent';
        result.message = '❌ ' + result.problem;
        return { result, open: true };
      }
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
      // Booking and waiting list both take the class id from the latest
      // LoadClass read. Opaque tokens can change between reads.
      const answer = await callHandler<WireAction>(
        page,
        origin,
        handler +
          '?id=' +
          encodeURIComponent(match.id) +
          '&ticks=' +
          ticks +
          '&connectionId='
      );
      const verdict = actionVerdict(answer);
      const msg = verdict.msg;
      if (verdict.ok === true) {
        result.success = true;
        result.message =
          state === 'Entrenar'
            ? '✅ ' + what + ' - Successfully booked! 💪'
            : '⏳ ' + what + ' - Added to waiting list. Fingers crossed! 🤞';
        return { result, open: true };
      }
      if (isAlreadyBookedMessage(msg)) {
        result.state = 'Borrar';
        result.message = 'ℹ️ ' + what + " - You're already booked";
        return { result, open: true };
      }
      if (isRetryableRefusal(msg) && attempt < BOOKING_RETRIES) {
        console.log(
          '↻ ' +
            what +
            places +
            ' — WODBuster asked to try again (' +
            msg +
            '). Reloading that day (' +
            (attempt + 1) +
            '/' +
            BOOKING_RETRIES +
            ').'
        );
        continue;
      }
      // Calendario_Avisar can answer with the refreshed day and no
      // EsCorrecto. Confirm the result from the class state instead of
      // treating a missing verdict as a refusal.
      if (verdict.ok === null && !msg) {
        console.log(
          'ℹ️ ' +
            handler +
            ' answered without a verdict (' +
            describeActionAnswer(answer) +
            ') — checking that day again.'
        );
        const refreshed = parseDay(await loadDay(page, origin, day));
        const again = pickClass(refreshed, time, className).match;
        if (again && stateToButton(again.rawState) === 'Borrar') {
          result.state = 'Borrar';
          result.success = state === 'Entrenar';
          result.message =
            state === 'Entrenar'
              ? '✅ ' + what + ' - Successfully booked! 💪'
              : 'ℹ️ ' + what + " - You're already booked";
          return { result, open: true };
        }
        if (
          again?.waiting ||
          stateToButton(again?.rawState ?? '') === 'No avisar'
        ) {
          result.state = state === 'Avisar' ? 'Avisar' : 'No avisar';
          result.success = state === 'Avisar';
          result.message =
            state === 'Avisar'
              ? '⏳ ' + what + ' - Added to waiting list. Fingers crossed! 🤞'
              : 'ℹ️ ' + what + " - You're already on the waiting list";
          return { result, open: true };
        }
        result.problem =
          what +
          places +
          ' — WODBuster answered without a verdict (' +
          describeActionAnswer(answer) +
          ')' +
          (again
            ? '; class is now ' +
              (again.rawState || 'empty') +
              (again.waiting ? ', waiting' : '')
            : '; class not found after reload');
        result.message = '❌ ' + result.problem;
        return { result, open: true };
      }
      console.log(
        'ℹ️ ' + handler + ' refusal (' + describeActionAnswer(answer) + ')'
      );
      result.problem =
        what + places + ' — WODBuster refused: ' + (msg || 'no reason given');
      result.message = '❌ ' + result.problem;
      if (isRetryableRefusal(msg)) result.retry = true;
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
        result.problem =
          what +
          places +
          ' — unrecognised state "' +
          match.rawState +
          '", not booked';
        result.message = '⚠️ ' + result.problem;
    }
    return { result, open: true };
  }

  // The loop always returns; this keeps TypeScript happy.
  throw new ApiError('booking retries ended without a result');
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
  for (let i = 0; i < SCAN_DAYS; i++) {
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

export interface NextOpening {
  date: string; // the first day that isn't open yet
  opensAt: number | null; // epoch ms, from WODBuster's countdown
}

// Finds when bookings open next: the first day (chosen or not) with no
// classes yet, and WODBuster's countdown for it. WODBuster only gives the
// countdown (SegundosHastaPublicacion) for the next day to open; later days
// come back empty with no countdown.
export async function findNextOpening(page: Page): Promise<NextOpening | null> {
  const origin = new URL(page.url()).origin;
  for (const d of windowDays()) {
    const sentAt = Date.now();
    const schedule = await withClearance(page, () =>
      loadDay(page, origin, d.day)
    );
    if (parseDay(schedule).length > 0) continue;
    // The server counted at some point during the request: use the middle.
    const at = (sentAt + Date.now()) / 2;
    const seconds = schedule.SegundosHastaPublicacion;
    console.log(
      '🕒 First day not open yet: ' +
        d.date +
        ' (WODBuster: SegundosHastaPublicacion=' +
        JSON.stringify(seconds) +
        ', PrimeraHoraPublicacion=' +
        JSON.stringify(schedule.PrimeraHoraPublicacion) +
        ')'
    );
    const opensAt =
      typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0
        ? Math.round(at + seconds * 1000)
        : null;
    return { date: d.date, opensAt };
  }
  return null;
}

export interface Opening {
  date: string | null; // the day that was waited for (chosen or not), if any
  schedule?: WireDay; // its classes, already fetched
}

// Waits, logged in, for the next day to open — the first day that isn't
// open yet, whether or not it's a day you go to (the one WODBuster gives
// its countdown for) — and returns the moment it does. Syncs with
// WODBuster's own countdown when it agrees with the expected opening
// (learned in earlier runs), refreshes it (and the session) every minute,
// and from just before the second asks every POLL_EVERY_MS until the
// classes show up. The checks never try to clear a Cloudflare challenge
// themselves: if one (or any other answer that isn't WODBuster's JSON)
// comes back, checking stops and the booking step takes over, which can
// clear it.
export async function waitForOpening(
  page: Page,
  waitUntil: number
): Promise<Opening> {
  const origin = new URL(page.url()).origin;
  let target: { day: Date; date: string } | null = null;
  let seconds: number | undefined;
  for (const d of windowDays()) {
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
      '📭 Every day in the next ' +
        SCAN_DAYS +
        ' days is already open — booking right away.'
    );
    return { date: null };
  }
  const day = target.day;
  const date = target.date;

  let plan = planOpening(Date.now(), waitUntil, seconds);
  const describe = () =>
    '⏱️ ' +
    date +
    ' opens at ' +
    madridClock(plan.targetMs) +
    ' (Spain time, ' +
    (plan.synced
      ? "WODBuster's countdown"
      : 'the opening time learned in earlier runs — WODBuster says ' +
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
    plan = planOpening(Date.now(), waitUntil, seconds);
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
  // Only the chosen days, up to the first one that isn't open yet.
  for (const d of orderDates(windowDays(), firstDate)) {
    const isFirst = d.date === firstDate;
    const preference = preferences[d.weekDay];
    if (!preference) continue;
    if (stopped && !isFirst) continue;
    if (covered.has(d.date)) continue;
    const { result, open } = await bookDayViaApi(
      page,
      origin,
      d.day,
      preference,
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

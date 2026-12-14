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
import { parsePreferenceValue } from './reservation';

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
        ' did not answer JSON (' +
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
  preference: string | null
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
  const schedule = await callHandler<WireDay>(
    page,
    origin,
    'LoadClass.ashx?ticks=' + ticks
  );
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

// Books every configured day in the window through the handlers. Throws
// ChallengeError if Cloudflare blocks the very first call (nothing was
// attempted then), so the caller can let the check clear and try again.
export async function bookViaApi(
  page: Page,
  preferences: ReservationPreferences
): Promise<Array<{ weekDay: string; result: ReservationResult }>> {
  const origin = new URL(page.url()).origin;
  const dayResults: Array<{ weekDay: string; result: ReservationResult }> = [];

  for (let i = 0; i < availableDays; i++) {
    const day = gymToday();
    day.setUTCDate(day.getUTCDate() + i);
    const weekDay = WEEKDAYS[day.getUTCDay()];
    const { result, open } = await bookDayViaApi(
      page,
      origin,
      day,
      preferences[weekDay]
    );
    dayResults.push({ weekDay, result });
    console.log(result.message);
    if (!open) {
      console.log('📆 Later days are not open yet either — stopping.');
      break;
    }
  }
  return dayResults;
}

import { existsSync, readFileSync, writeFileSync } from 'fs';
import {
  BookingState,
  ReservationResult,
  TerminalBookingStatus,
} from '../types';
import { gymToday } from './date';
import { LearnedOpening, parseOpening } from '../gate';

// Kept between runs with actions/cache (see daily-reservation.yml).
export const STATE_FILE = 'booking-state.json';

export interface StateFile {
  // Days already dealt with (booked, waitlisted…), so later runs skip them.
  bookings: BookingState;
  // When a run last finished going through the classes (epoch ms). A queued
  // run for the same opening finds it later than the opening and stops.
  checkedAfter?: number;
  // When the gym opens bookings, learned from WODBuster (read by src/gate.ts).
  opening?: LearnedOpening;
  // When a run last set out to learn it while nothing was learned yet.
  learnAttemptAt?: number;
  // Chosen days that were open but not booked because WODBuster asked to
  // try again. Later scheduled runs recover these without waiting for the
  // next opening.
  retry?: string[];
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function onlyDates(value: unknown): BookingState {
  if (!value || typeof value !== 'object') return {};
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter(
      ([k, v]) => ISO_DATE.test(k) && typeof v === 'string'
    )
  ) as BookingState;
}

function onlyRetryDates(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.filter(
        (d): d is string => typeof d === 'string' && ISO_DATE.test(d)
      )
    ),
  ].sort();
}

function pruneRetryDates(dates: string[] | undefined): string[] {
  const today = gymToday().toISOString().slice(0, 10);
  return onlyRetryDates(dates).filter(d => d >= today);
}

// Reads the state file; 2.x saved just the bookings map, which still loads.
export function parseState(json: string): StateFile {
  try {
    const raw = JSON.parse(json);
    if (raw && typeof raw === 'object' && 'bookings' in raw) {
      const state: StateFile = { bookings: onlyDates(raw.bookings) };
      if (typeof raw.checkedAfter === 'number')
        state.checkedAfter = raw.checkedAfter;
      const opening = parseOpening(raw.opening);
      if (opening) state.opening = opening;
      if (typeof raw.learnAttemptAt === 'number')
        state.learnAttemptAt = raw.learnAttemptAt;
      const retry = onlyRetryDates(raw.retry);
      if (retry.length > 0) state.retry = retry;
      return state;
    }
    return { bookings: onlyDates(raw) };
  } catch {
    return { bookings: {} };
  }
}

export function loadState(): StateFile {
  if (!existsSync(STATE_FILE)) return { bookings: {} };
  return parseState(readFileSync(STATE_FILE, 'utf-8'));
}

export function saveState(state: StateFile): void {
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

function pruneOldDates(bookings: BookingState): BookingState {
  const today = gymToday();
  return Object.fromEntries(
    Object.entries(bookings).filter(([date]) => new Date(date) >= today)
  );
}

const TERMINAL: TerminalBookingStatus[] = [
  'booked',
  'waitlisted',
  'finished',
  'different-time',
];

export function isDateCovered(bookings: BookingState, date: string): boolean {
  return TERMINAL.includes(bookings[date]);
}

export function coveredDates(state: StateFile): Set<string> {
  return new Set(
    Object.keys(state.bookings).filter(d => isDateCovered(state.bookings, d))
  );
}

// Dates still waiting for a later run to book, today or later.
export function pendingRetryDates(state: StateFile): string[] {
  return pruneRetryDates(state.retry);
}

export function hasPendingRetry(state: StateFile): boolean {
  return pendingRetryDates(state).length > 0;
}

// True when an earlier run already went through the classes after this
// opening (epoch ms) — e.g. a second scheduled run queued behind it.
// A leftover retry means that earlier run did not finish the booking.
export function alreadyCheckedAfter(
  state: StateFile,
  openingAt: number | null
): boolean {
  if (hasPendingRetry(state)) return false;
  return (
    openingAt !== null &&
    state.checkedAfter !== undefined &&
    state.checkedAfter >= openingAt
  );
}

export function terminalStatusFromResult(
  result: ReservationResult
): TerminalBookingStatus | null {
  const { state, success } = result;
  if (state === 'Borrar') return 'booked';
  if (state === 'Finalizada') return 'finished';
  if (state === 'Cambiar') return 'different-time';
  if (state === 'Entrenar' && success) return 'booked';
  if (state === 'Avisar' && success) return 'waitlisted';
  if (state === 'No avisar') return 'waitlisted';
  return null;
}

export function updateState(
  current: StateFile,
  dayResults: Array<{ date?: string; result: ReservationResult }>,
  checkedAt: number = Date.now()
): StateFile {
  const bookings = pruneOldDates(current.bookings);
  const retry = new Set(pruneRetryDates(current.retry));
  for (const { date, result } of dayResults) {
    if (!date) continue;
    const status = terminalStatusFromResult(result);
    if (status) {
      bookings[date] = status;
      retry.delete(date);
    } else if (result.retry) {
      retry.add(date);
    }
  }
  const next: StateFile = { ...current, bookings, checkedAfter: checkedAt };
  const pending = [...retry].sort();
  if (pending.length > 0) next.retry = pending;
  else delete next.retry;
  return next;
}

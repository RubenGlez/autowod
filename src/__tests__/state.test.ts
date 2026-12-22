import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  alreadyCheckedAfter,
  coveredDates,
  parseState,
  updateState,
  terminalStatusFromResult,
} from '../services/state';
import { ReservationResult } from '../types';

function makeResult(
  state?: ReservationResult['state'],
  success = false
): ReservationResult {
  return { success, message: '', weekDay: 'monday', state };
}

describe('terminalStatusFromResult', () => {
  it('maps Borrar to booked', () => {
    expect(terminalStatusFromResult(makeResult('Borrar'))).toBe('booked');
  });

  it('maps Finalizada to finished', () => {
    expect(terminalStatusFromResult(makeResult('Finalizada'))).toBe('finished');
  });

  it('maps Cambiar to different-time', () => {
    expect(terminalStatusFromResult(makeResult('Cambiar'))).toBe(
      'different-time'
    );
  });

  it('maps successful Entrenar to booked', () => {
    expect(terminalStatusFromResult(makeResult('Entrenar', true))).toBe(
      'booked'
    );
  });

  it('maps successful Avisar to waitlisted', () => {
    expect(terminalStatusFromResult(makeResult('Avisar', true))).toBe(
      'waitlisted'
    );
  });

  it('maps No avisar (already on the waiting list) to waitlisted', () => {
    expect(terminalStatusFromResult(makeResult('No avisar', false))).toBe(
      'waitlisted'
    );
  });

  it('returns null for failed Entrenar (booking error)', () => {
    expect(terminalStatusFromResult(makeResult('Entrenar', false))).toBeNull();
  });

  it('returns null for failed Avisar (waitlist error)', () => {
    expect(terminalStatusFromResult(makeResult('Avisar', false))).toBeNull();
  });

  it('returns null when no button state', () => {
    expect(terminalStatusFromResult(makeResult(undefined))).toBeNull();
  });
});

describe('parseState', () => {
  it('reads the 3.0 shape', () => {
    const s = parseState(
      JSON.stringify({ bookings: { '2026-05-19': 'booked' }, checkedAfter: 5 })
    );
    expect(s).toEqual({
      bookings: { '2026-05-19': 'booked' },
      checkedAfter: 5,
    });
  });

  it('still reads a 2.x state file (just the bookings)', () => {
    expect(parseState('{"2026-05-19":"booked","junk":1}')).toEqual({
      bookings: { '2026-05-19': 'booked' },
    });
  });

  it('keeps the learned opening and the last attempt to learn it', () => {
    const opening = {
      byWeekday: { tuesday: '22:30' },
      last: '22:30',
      learnedAt: 1,
    };
    expect(
      parseState(JSON.stringify({ bookings: {}, opening, learnAttemptAt: 2 }))
    ).toEqual({ bookings: {}, opening, learnAttemptAt: 2 });
    // A malformed opening is dropped (the gate then learns it again).
    expect(
      parseState(JSON.stringify({ bookings: {}, opening: { last: 'soon' } }))
    ).toEqual({ bookings: {} });
  });

  it('starts empty on a broken file', () => {
    expect(parseState('not json')).toEqual({ bookings: {} });
  });
});

describe('coveredDates', () => {
  it('accepts all four terminal statuses', () => {
    const bookings = {
      '2026-05-19': 'booked' as const,
      '2026-05-20': 'waitlisted' as const,
      '2026-05-21': 'finished' as const,
      '2026-05-22': 'different-time' as const,
    };
    expect([...coveredDates({ bookings })]).toEqual(Object.keys(bookings));
  });
});

describe('alreadyCheckedAfter', () => {
  it('is true only when an earlier run checked after this opening', () => {
    expect(alreadyCheckedAfter({ bookings: {}, checkedAfter: 100 }, 90)).toBe(
      true
    );
    expect(alreadyCheckedAfter({ bookings: {}, checkedAfter: 80 }, 90)).toBe(
      false
    );
    expect(alreadyCheckedAfter({ bookings: {} }, 90)).toBe(false);
    // Manual runs have no opening: never skipped.
    expect(alreadyCheckedAfter({ bookings: {}, checkedAfter: 100 }, null)).toBe(
      false
    );
  });

  it('does not skip a queued run when a day still needs a retry', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-22T08:00:00Z'));
    expect(
      alreadyCheckedAfter(
        { bookings: {}, checkedAfter: 100, retry: ['2026-12-23'] },
        90
      )
    ).toBe(false);
    vi.useRealTimers();
  });
});

describe('updateState', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-19T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const empty = () => ({ bookings: {} });

  it('adds a newly booked date and records when it checked', () => {
    const next = updateState(empty(), [
      { date: '2026-05-19', result: makeResult('Borrar') },
    ]);
    expect(next.bookings['2026-05-19']).toBe('booked');
    expect(next.checkedAfter).toBe(Date.parse('2026-05-19T12:00:00Z'));
  });

  it('adds a waitlisted date', () => {
    const next = updateState(empty(), [
      { date: '2026-05-20', result: makeResult('Avisar', true) },
    ]);
    expect(next.bookings['2026-05-20']).toBe('waitlisted');
  });

  it('prunes dates before today and keeps today and later', () => {
    const next = updateState(
      {
        bookings: {
          '2026-05-18': 'booked',
          '2026-05-19': 'booked',
          '2026-05-25': 'waitlisted',
        },
      },
      []
    );
    expect(next.bookings).toEqual({
      '2026-05-19': 'booked',
      '2026-05-25': 'waitlisted',
    });
  });

  it('skips results with no terminal status or no date', () => {
    const next = updateState(empty(), [
      { date: '2026-05-19', result: makeResult('Entrenar', false) },
      { date: undefined, result: makeResult('Borrar') },
    ]);
    expect(next.bookings).toEqual({});
  });

  it('keeps a try-again failure for a later run, and clears it once booked', () => {
    const failed = updateState(empty(), [
      {
        date: '2026-05-21',
        result: {
          ...makeResult('Entrenar', false),
          problem: 'WODBuster refused',
          retry: true,
        },
      },
    ]);
    expect(failed.retry).toEqual(['2026-05-21']);
    const booked = updateState(failed, [
      { date: '2026-05-21', result: makeResult('Entrenar', true) },
    ]);
    expect(booked.bookings['2026-05-21']).toBe('booked');
    expect(booked.retry).toBeUndefined();
  });
});

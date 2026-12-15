import { describe, it, expect } from 'vitest';
import {
  getReservationKey,
  resultsMarkdown,
  statusLabel,
} from '../services/reservation';
import { ReservationResult } from '../types';

describe('getReservationKey', () => {
  it('formats evening time as reservation key', () => {
    expect(getReservationKey('17:00')).toBe('h170000');
  });

  it('formats morning time with leading zero', () => {
    expect(getReservationKey('09:30')).toBe('h093000');
  });

  it('formats midday time', () => {
    expect(getReservationKey('12:00')).toBe('h120000');
  });
});

describe('results summary', () => {
  const r = (extra: Partial<ReservationResult>): ReservationResult => ({
    success: false,
    message: '',
    weekDay: 'monday',
    ...extra,
  });

  it('labels each outcome', () => {
    expect(statusLabel(r({ state: 'Entrenar', success: true }))).toBe(
      '✅ Booked'
    );
    expect(statusLabel(r({ state: 'Borrar' }))).toBe('ℹ️ Already booked');
    expect(statusLabel(r({ message: '🔒 Monday is not open' }))).toBe(
      '🔒 Not open yet'
    );
    expect(statusLabel(r({ problem: 'No "Yoga" class' }))).toMatch(
      /Not booked/
    );
  });

  it('lists problems under "Needs your attention"', () => {
    const md = resultsMarkdown([
      {
        weekDay: 'monday',
        result: r({
          date: '2026-12-14',
          time: '18:30',
          state: 'Entrenar',
          success: true,
        }),
      },
      {
        weekDay: 'tuesday',
        result: r({
          date: '2026-12-15',
          time: '20:00',
          problem: 'No "Yoga" class at 20:00 — at 20:00 there is: WOD',
        }),
      },
    ]);
    expect(md).toContain('| Monday 2026-12-14 | 18:30 | ✅ Booked |');
    expect(md).toContain('### ⚠️ Needs your attention');
    expect(md).toContain('- No "Yoga" class at 20:00');
  });

  it('says so when there was nothing to book', () => {
    expect(resultsMarkdown([])).toContain('Nothing new to book');
  });
});

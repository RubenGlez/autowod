import { describe, it, expect } from 'vitest';
import {
  madridClock,
  orderDates,
  parseWaitUntil,
  planOpening,
  SYNC_TOLERANCE_MS,
} from '../services/timing';

describe('planOpening', () => {
  const booking = Date.parse('2026-12-14T21:30:00Z');
  it("trusts WODBuster's countdown when it agrees with BOOKING_TIME", () => {
    const now = booking - 5 * 60e3;
    const plan = planOpening(now, booking, 5 * 60 - 0.4);
    expect(plan.synced).toBe(true);
    expect(plan.targetMs).toBe(now + (5 * 60 - 0.4) * 1000);
  });
  it('corrects a runner clock that is a few seconds off', () => {
    const now = booking - 5 * 60e3;
    expect(planOpening(now, booking, 5 * 60 + 3).targetMs).toBe(booking + 3000);
  });
  it('keeps BOOKING_TIME when the countdown points elsewhere', () => {
    const now = booking - 5 * 60e3;
    const plan = planOpening(
      now,
      booking,
      5 * 60 + SYNC_TOLERANCE_MS / 1000 + 60
    );
    expect(plan).toEqual({ targetMs: booking, synced: false });
  });
  it('keeps BOOKING_TIME without a countdown', () => {
    expect(planOpening(0, booking, undefined)).toEqual({
      targetMs: booking,
      synced: false,
    });
    expect(planOpening(0, booking, 0)).toEqual({
      targetMs: booking,
      synced: false,
    });
  });
});

describe('orderDates', () => {
  const days = ['2026-12-14', '2026-12-15', '2026-12-16'].map(date => ({
    date,
  }));
  it('puts the day that just opened first', () => {
    expect(orderDates(days, '2026-12-16').map(d => d.date)).toEqual([
      '2026-12-16',
      '2026-12-14',
      '2026-12-15',
    ]);
  });
  it('keeps calendar order otherwise', () => {
    expect(orderDates(days, null).map(d => d.date)).toEqual([
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
    ]);
    expect(orderDates(days, '2027-01-01').map(d => d.date)).toEqual([
      '2026-12-14',
      '2026-12-15',
      '2026-12-16',
    ]);
  });
});

describe('parseWaitUntil / madridClock', () => {
  it('parses epoch seconds from the gate', () => {
    expect(parseWaitUntil('1765747800')).toBe(1765747800000);
    expect(parseWaitUntil('')).toBeNull();
    expect(parseWaitUntil(undefined)).toBeNull();
    expect(parseWaitUntil('abc')).toBeNull();
  });
  it('formats Madrid time with milliseconds', () => {
    expect(madridClock(Date.parse('2026-12-14T21:30:00.042Z'))).toBe(
      '22:30:00.042'
    );
  });
});

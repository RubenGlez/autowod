import { describe, it, expect } from 'vitest';
import {
  decide,
  madridEpoch,
  madridParts,
  normalizeBookingTime,
} from '../gate';

// Instants given in UTC; Madrid is UTC+1 in winter, UTC+2 in summer.
const at = (iso: string) => new Date(iso);
const sched = (
  iso: string,
  extra: Partial<Parameters<typeof decide>[0]> = {}
) => decide({ now: at(iso), event: 'schedule', ...extra });

describe('madridEpoch / madridParts', () => {
  it('resolves winter and summer offsets', () => {
    expect(new Date(madridEpoch('2026-12-14', '22:30')).toISOString()).toBe(
      '2026-12-14T21:30:00.000Z'
    );
    expect(new Date(madridEpoch('2026-07-14', '22:30')).toISOString()).toBe(
      '2026-07-14T20:30:00.000Z'
    );
  });
  it('handles the days the clocks change', () => {
    expect(new Date(madridEpoch('2026-03-29', '22:30')).toISOString()).toBe(
      '2026-03-29T20:30:00.000Z'
    );
    expect(new Date(madridEpoch('2026-10-25', '22:30')).toISOString()).toBe(
      '2026-10-25T21:30:00.000Z'
    );
  });
  it('reads the Madrid calendar date after midnight UTC+1', () => {
    expect(madridParts(at('2026-12-14T23:30:00Z'))).toMatchObject({
      date: '2026-12-15',
      weekday: 'tuesday',
      time: '00:30',
    });
  });
});

describe('normalizeBookingTime', () => {
  it('pads and validates', () => {
    expect(normalizeBookingTime('9:05').time).toBe('09:05');
    expect(normalizeBookingTime(undefined).time).toBe('22:30');
    const bad = normalizeBookingTime('25:00');
    expect(bad.time).toBe('22:30');
    expect(bad.note).toMatch(/Unknown BOOKING_TIME/);
  });
});

describe('decide — scheduled runs', () => {
  it('stops straight away when the booking time is more than 5h off', () => {
    const r = sched('2026-12-14T03:53:00Z'); // 04:53 Madrid
    expect(r.proceed).toBe(false);
    expect(r.notes[0]).toMatch(/too early/);
  });
  it('proceeds and waits when within 5h before', () => {
    const r = sched('2026-12-14T17:00:00Z'); // 18:00 Madrid
    expect(r.proceed).toBe(true);
    expect(r.waitUntil).toBe(Date.parse('2026-12-14T21:30:00Z'));
  });
  it('proceeds exactly at the 5h edge, not a minute before', () => {
    expect(sched('2026-12-14T16:30:00Z').proceed).toBe(true);
    expect(sched('2026-12-14T16:29:00Z').proceed).toBe(false);
  });
  it('books right away up to 10 min late, and stops after that', () => {
    const late = sched('2026-12-14T21:38:00Z');
    expect(late).toMatchObject({ proceed: true, waitUntil: null });
    expect(sched('2026-12-14T21:41:00Z').proceed).toBe(false);
  });
  it('a run at 02:12 Madrid no longer books at the wrong time', () => {
    expect(sched('2026-12-14T01:12:00Z').proceed).toBe(false);
  });
  it('handles a booking time just before midnight from the next day', () => {
    const r = sched('2026-12-14T23:02:00Z', { bookingTime: '23:55' }); // 00:02 Madrid, 7 min late
    expect(r).toMatchObject({ proceed: true, waitUntil: null });
  });
  it('handles an early booking time whose window starts the evening before', () => {
    const r = sched('2026-12-14T23:30:00Z', { bookingTime: '03:00' }); // 00:30 Madrid
    expect(r.proceed).toBe(true);
    expect(r.waitUntil).toBe(Date.parse('2026-12-15T02:00:00Z'));
  });
  it('uses summer time in July', () => {
    const r = sched('2026-07-14T19:00:00Z'); // 21:00 Madrid (UTC+2)
    expect(r.waitUntil).toBe(Date.parse('2026-07-14T20:30:00Z'));
  });
  it('weekly mode gates on the day the booking lands on', () => {
    // Sunday 13 Dec 2026, 20:00 Madrid
    expect(
      sched('2026-12-13T19:00:00Z', { frequency: 'weekly', weekday: 'sunday' })
        .proceed
    ).toBe(true);
    expect(
      sched('2026-12-14T19:00:00Z', { frequency: 'weekly', weekday: 'sunday' })
        .proceed
    ).toBe(false);
    // 23:55 booking reached from 00:02 Monday is still Sunday's window
    expect(
      sched('2026-12-13T23:02:00Z', {
        frequency: 'weekly',
        weekday: 'sunday',
        bookingTime: '23:55',
      }).proceed
    ).toBe(true);
  });
  it('falls back to daily on an unknown weekday or frequency', () => {
    const r = sched('2026-12-14T19:00:00Z', {
      frequency: 'weekly',
      weekday: 'funday',
    });
    expect(r.proceed).toBe(true);
    expect(r.notes[0]).toMatch(/Unknown BOOKING_WEEKDAY/);
    expect(
      sched('2026-12-14T19:00:00Z', { frequency: 'hourly' }).notes[0]
    ).toMatch(/Unknown BOOKING_FREQUENCY/);
  });
  it('with a run every two hours, at least two land in the window whatever the GitHub delay', () => {
    const window = Date.parse('2026-12-14T21:30:00Z');
    for (let delayMin = 0; delayMin < 24 * 60; delayMin += 7) {
      let hits = 0;
      // Cron '23 1-23/2 * * *' from 12 to 15 Dec, each run started delayMin late.
      for (
        let slot = Date.parse('2026-12-12T01:23:00Z');
        slot < Date.parse('2026-12-15T00:00:00Z');
        slot += 2 * 3600e3
      ) {
        const now = slot + delayMin * 60e3;
        const r = decide({ now: new Date(now), event: 'schedule' });
        if (!r.proceed) continue;
        if (
          r.waitUntil === window ||
          (r.waitUntil === null && now >= window && now <= window + 10 * 60e3)
        )
          hits++;
      }
      expect(hits, 'delay ' + delayMin + ' min').toBeGreaterThanOrEqual(2);
    }
  });
});

describe('decide — manual runs', () => {
  it('books right away by default, even in weekly mode', () => {
    const r = decide({
      now: at('2026-12-14T09:00:00Z'),
      event: 'workflow_dispatch',
      frequency: 'weekly',
      weekday: 'sunday',
    });
    expect(r).toMatchObject({ proceed: true, waitUntil: null });
  });
  it('can wait for the booking time when asked', () => {
    const r = decide({
      now: at('2026-12-14T17:00:00Z'),
      event: 'workflow_dispatch',
      waitForWindow: true,
    });
    expect(r.waitUntil).toBe(Date.parse('2026-12-14T21:30:00Z'));
  });
  it('refuses a wait longer than one job can last', () => {
    const r = decide({
      now: at('2026-12-14T09:00:00Z'),
      event: 'workflow_dispatch',
      waitForWindow: true,
    });
    expect(r.proceed).toBe(false);
  });
});

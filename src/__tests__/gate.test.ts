import { describe, it, expect } from 'vitest';
import {
  decide,
  LEARN_RETRY_MS,
  LearnedOpening,
  learnOpening,
  madridEpoch,
  madridParts,
  openingTimeFor,
  readGateState,
} from '../gate';

// Instants given in UTC; Madrid is UTC+1 in winter, UTC+2 in summer.
const at = (iso: string) => new Date(iso);
// What Osadia's countdown teaches: bookings open at 22:30.
const op = (last: string, byWeekday: Record<string, string> = {}) => ({
  byWeekday,
  last,
  learnedAt: 0,
});
const osadia = op('22:30');
const sched = (
  iso: string,
  extra: Partial<Parameters<typeof decide>[0]> = {}
) => decide({ now: at(iso), event: 'schedule', opening: osadia, ...extra });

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
    const r = sched('2026-12-14T23:02:00Z', { opening: op('23:55') }); // 00:02 Madrid, 7 min late
    expect(r).toMatchObject({ proceed: true, waitUntil: null });
  });
  it('handles an early booking time whose window starts the evening before', () => {
    const r = sched('2026-12-14T23:30:00Z', { opening: op('03:00') }); // 00:30 Madrid
    expect(r.proceed).toBe(true);
    expect(r.waitUntil).toBe(Date.parse('2026-12-15T02:00:00Z'));
  });
  it('uses summer time in July', () => {
    const r = sched('2026-07-14T19:00:00Z'); // 21:00 Madrid (UTC+2)
    expect(r.waitUntil).toBe(Date.parse('2026-07-14T20:30:00Z'));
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
        const r = decide({
          now: new Date(now),
          event: 'schedule',
          opening: osadia,
        });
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
  it('always books right away', () => {
    for (const iso of ['2026-12-14T09:00:00Z', '2026-12-14T21:00:00Z']) {
      const r = decide({ now: at(iso), event: 'workflow_dispatch' });
      expect(r).toMatchObject({
        proceed: true,
        waitUntil: null,
        openingAt: null,
      });
    }
  });
});

describe('decide — the opening a run is for', () => {
  it('reports it before and just after the opening', () => {
    const opening = Date.parse('2026-12-14T21:30:00Z');
    expect(sched('2026-12-14T19:00:00Z').openingAt).toBe(opening);
    expect(sched('2026-12-14T21:35:00Z')).toMatchObject({
      waitUntil: null,
      openingAt: opening,
    });
    expect(sched('2026-12-14T10:00:00Z').openingAt).toBeNull();
  });
});

describe('decide — nothing learned yet', () => {
  it('goes ahead to learn (and book) on the first scheduled run', () => {
    const r = sched('2026-12-14T09:00:00Z', { opening: null });
    expect(r).toMatchObject({
      proceed: true,
      waitUntil: null,
      openingAt: null,
    });
    expect(r.notes[0]).toMatch(/doesn't know yet/);
  });
  it('tries at most once every 6 hours', () => {
    const last = Date.parse('2026-12-14T09:00:00Z');
    const r = (iso: string) =>
      sched(iso, { opening: null, learnAttemptAt: last }).proceed;
    expect(r('2026-12-14T11:00:00Z')).toBe(false);
    expect(r(new Date(last + LEARN_RETRY_MS).toISOString())).toBe(true);
  });
  it('ignores an attempt time in the future', () => {
    const r = sched('2026-12-14T09:00:00Z', {
      opening: null,
      learnAttemptAt: Date.parse('2026-12-15T09:00:00Z'),
    });
    expect(r.proceed).toBe(true);
  });
});

describe('decide — opening times by weekday', () => {
  it('uses the weekday time when known, else the last one seen', () => {
    // Saturdays open at 12:00, other days 22:30.
    const opening = op('22:30', { saturday: '12:00', monday: '22:30' });
    // Saturday 19 Dec 2026, 09:00 Madrid: within 5h of 12:00.
    const sat = sched('2026-12-19T08:00:00Z', { opening });
    expect(sat.waitUntil).toBe(Date.parse('2026-12-19T11:00:00Z'));
    // Friday 18 Dec, 20:00 Madrid: Friday not seen yet -> last (22:30).
    const fri = sched('2026-12-18T19:00:00Z', { opening });
    expect(fri.waitUntil).toBe(Date.parse('2026-12-18T21:30:00Z'));
    expect(openingTimeFor(opening, 'sunday')).toBe('22:30');
  });
});

describe('learnOpening', () => {
  const now = Date.parse('2026-12-15T09:18:00Z'); // Tuesday 10:18 Madrid
  it('learns the Madrid time and weekday of the opening, rounded to the minute', () => {
    // Countdown says 12h 11min 59.6s -> Tuesday 22:29:59.6 Madrid.
    const opensAt = Date.parse('2026-12-15T21:29:59.600Z');
    expect(learnOpening(null, opensAt, now)).toEqual({
      byWeekday: { tuesday: '22:30' },
      last: '22:30',
      learnedAt: now,
    });
  });
  it('keeps other weekdays and adds new ones', () => {
    const prev: LearnedOpening = op('22:30', {
      tuesday: '22:30',
      saturday: '12:00',
    });
    const wed = learnOpening(prev, Date.parse('2026-12-16T21:30:00Z'), now);
    expect(wed?.byWeekday).toEqual({
      tuesday: '22:30',
      wednesday: '22:30',
      saturday: '12:00',
    });
  });
  it('moves every weekday that had the old time when the gym changes it', () => {
    const prev = op('22:30', {
      monday: '22:30',
      tuesday: '22:30',
      saturday: '12:00',
    });
    const moved = learnOpening(prev, Date.parse('2026-12-15T20:00:00Z'), now);
    expect(moved).toMatchObject({
      last: '21:00',
      byWeekday: { monday: '21:00', tuesday: '21:00', saturday: '12:00' },
    });
  });
  it('rejects countdowns in the past, absurdly far away or not a number', () => {
    expect(learnOpening(null, now - 1000, now)).toBeNull();
    expect(learnOpening(null, now + 30 * 24 * 3600e3, now)).toBeNull();
    expect(learnOpening(null, NaN, now)).toBeNull();
  });
  it('follows summer time', () => {
    const july = Date.parse('2026-07-14T08:00:00Z');
    expect(
      learnOpening(null, Date.parse('2026-07-14T20:30:00Z'), july)?.last
    ).toBe('22:30');
  });
});

describe('readGateState', () => {
  it('reads the learned opening and the last attempt', () => {
    const json = JSON.stringify({
      bookings: {},
      opening: {
        byWeekday: { tuesday: '22:30', x: 'bad' },
        last: '22:30',
        learnedAt: 5,
      },
      learnAttemptAt: 7,
    });
    expect(readGateState(json)).toEqual({
      opening: { byWeekday: { tuesday: '22:30' }, last: '22:30', learnedAt: 5 },
      learnAttemptAt: 7,
      retry: [],
    });
  });
  it('reads leftover days that still need a booking retry', () => {
    expect(
      readGateState(
        JSON.stringify({
          bookings: {},
          retry: ['2026-12-23', 'nope', '2026-12-23'],
        })
      ).retry
    ).toEqual(['2026-12-23']);
  });
  it('treats a missing, 2.x or broken file as nothing learned', () => {
    const none = { opening: null, learnAttemptAt: null, retry: [] };
    expect(readGateState(null)).toEqual(none);
    expect(readGateState('{"2026-12-16":"booked"}')).toEqual(none);
    expect(readGateState('{oops')).toEqual(none);
    expect(readGateState('{"opening":{"last":"25:00"}}')).toEqual(none);
  });
});

describe('decide — recover an unbooked open day', () => {
  it('lets a later run book a leftover day instead of waiting for the next opening', () => {
    // 00:38 Madrid on 22 Dec: next opening is 22:30, far outside the window.
    const r = sched('2026-12-21T23:38:00Z', { retry: ['2026-12-23'] });
    expect(r).toMatchObject({
      proceed: true,
      waitUntil: null,
      openingAt: null,
    });
    expect(r.notes[0]).toMatch(/still unbooked/);
  });
  it('still waits for the opening second when nothing is left to recover', () => {
    const r = sched('2026-12-14T17:00:00Z');
    expect(r.proceed).toBe(true);
    expect(r.waitUntil).toBe(Date.parse('2026-12-14T21:30:00Z'));
  });
  it('does not log in every two hours when the leftover day is already past', () => {
    const r = sched('2026-12-22T07:37:00Z', { retry: ['2026-12-21'] });
    expect(r.proceed).toBe(false);
    expect(r.notes[0]).toMatch(/too early/);
  });
  it('recovers now even inside the approach window, so the missed class is not left until tonight', () => {
    const r = sched('2026-12-14T17:00:00Z', { retry: ['2026-12-16'] });
    expect(r).toMatchObject({
      proceed: true,
      waitUntil: null,
      openingAt: null,
    });
  });
});

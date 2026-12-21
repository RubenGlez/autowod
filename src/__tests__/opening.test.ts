import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Page } from 'playwright-core';
import { waitForOpening } from '../services/api';
import { POLL_EVERY_MS, POLL_LEAD_MS } from '../services/timing';

const ORIGIN = 'https://osadia.wodbuster.com';
const RESERVATIONS = ORIGIN + '/athlete/reservas.aspx';

const closed = { Data: [], SegundosHastaPublicacion: 2 };
const open = {
  Data: [
    {
      Hora: '19:30:00',
      Valores: [
        {
          TipoEstado: 'Inscribible',
          Valor: { Id: 11, Nombre: 'CrossFit', HoraComienzo: '19:30:00' },
        },
      ],
    },
  ],
};
const json = (body: unknown) => ({
  status: 200,
  contentType: 'application/json; charset=utf-8',
  mitigated: null,
  finalUrl: RESERVATIONS,
  body: JSON.stringify(body),
});
const challenge: Answer = {
  status: 403,
  contentType: 'text/html',
  mitigated: 'challenge',
  finalUrl: RESERVATIONS,
  body: '<html><title>Just a moment...</title></html>',
};
const htmlPage: Answer = {
  status: 200,
  contentType: 'text/html',
  mitigated: null,
  finalUrl: RESERVATIONS,
  body: '<html><title>Error</title></html>',
};
const serverError: Answer = {
  status: 503,
  contentType: 'text/html',
  mitigated: null,
  finalUrl: RESERVATIONS,
  body: 'Service unavailable',
};

type Answer = Omit<ReturnType<typeof json>, 'mitigated'> & {
  mitigated: string | null;
};

// A page whose in-page fetch answers LoadClass from a script of responses;
// the last one repeats. Records every call and any navigation.
function fakePage(answers: Answer[]) {
  const calls: number[] = [];
  const navigations: string[] = [];
  const page = {
    url: () => RESERVATIONS,
    evaluate: async (_fn: unknown, url: string) => {
      expect(url).toContain('/athlete/handlers/LoadClass.ashx');
      calls.push(Date.now());
      return answers[Math.min(calls.length - 1, answers.length - 1)];
    },
    goto: async (url: string) => {
      navigations.push(url);
      return null;
    },
  };
  return { page: page as unknown as Page, calls, navigations };
}

// The day is "due" to open POLL_LEAD_MS + 300 ms from now, so the checks
// start ~300 ms into the test.
const soon = () => Date.now() + POLL_LEAD_MS + 300;

async function run(answers: Answer[]) {
  const fake = fakePage(answers);
  const logs: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((m?: unknown) => {
    logs.push(String(m));
  });
  const opening = await waitForOpening(fake.page, soon());
  return { ...fake, logs, opening };
}

afterEach(() => vi.restoreAllMocks());

describe('waitForOpening — checks around the opening second', () => {
  it('checks every ~750 ms', () => {
    expect(POLL_EVERY_MS).toBe(750);
  });

  it('returns the classes once the day opens, spacing the checks 750 ms apart', async () => {
    // 1: finding the day that is about to open; 2-3: still closed; 4: open.
    const { opening, calls, navigations } = await run([
      json(closed),
      json(closed),
      json(closed),
      json(open),
    ]);
    expect(opening.date).not.toBeNull();
    expect(opening.schedule).toEqual(open);
    expect(calls).toHaveLength(4);
    expect(navigations).toEqual([]);
    for (let i = 2; i < calls.length; i++) {
      expect(calls[i] - calls[i - 1]).toBeGreaterThanOrEqual(
        POLL_EVERY_MS - 20
      );
    }
  });

  it('stops checking and hands over to booking when Cloudflare challenges a check', async () => {
    const { opening, calls, navigations, logs } = await run([
      json(closed),
      challenge,
      json(open),
    ]);
    expect(opening.date).not.toBeNull();
    expect(opening.schedule).toBeUndefined();
    expect(calls).toHaveLength(2);
    // No attempt to clear the check on the reservations page here.
    expect(navigations).toEqual([]);
    expect(logs.join('\n')).toMatch(
      /Cloudflare answered LoadClass\.ashx with a challenge.*stopping the checks and booking now/
    );
  });

  it('stops checking and hands over to booking when a check does not answer JSON', async () => {
    const { opening, calls, navigations, logs } = await run([
      json(closed),
      htmlPage,
      json(open),
    ]);
    expect(opening.schedule).toBeUndefined();
    expect(calls).toHaveLength(2);
    expect(navigations).toEqual([]);
    expect(logs.join('\n')).toMatch(
      /did not answer JSON.*stopping the checks and booking now/
    );
  });

  it('keeps checking after another failure, such as a 5xx', async () => {
    const { opening, calls, logs } = await run([
      json(closed),
      serverError,
      json(open),
    ]);
    expect(opening.schedule).toEqual(open);
    expect(calls).toHaveLength(3);
    expect(logs.join('\n')).toMatch(/answered HTTP 503\) — checking again/);
  });
});

const dayWithClasses = {
  Data: [
    {
      Hora: '19:30:00',
      Valores: [
        {
          TipoEstado: 'Borrable',
          Valor: { Id: 21, Nombre: 'WOD', HoraComienzo: '19:30:00' },
        },
      ],
    },
  ],
};
// A later day that isn't open: WODBuster gives no countdown for it.
const closedLater = { Data: [] };

// Answers LoadClass per day. A day listed in "opens" answers with classes
// from its second request on (it opens while being watched).
function fakeGym(days: Record<string, unknown>, opens: string[] = []) {
  const asked: string[] = [];
  const seen: Record<string, number> = {};
  const page = {
    url: () => RESERVATIONS,
    evaluate: async (_fn: unknown, url: string) => {
      const ticks = /ticks=(\d+)/.exec(url)?.[1] ?? '';
      const date = new Date(Number(ticks) * 1000).toISOString().slice(0, 10);
      asked.push(date);
      seen[date] = (seen[date] ?? 0) + 1;
      const body =
        opens.includes(date) && seen[date] > 1
          ? dayWithClasses
          : (days[date] ?? closedLater);
      return json(body);
    },
    goto: async () => null,
  };
  return { page: page as unknown as Page, asked };
}

// Days open from "from" up to and including "lastOpen"; the next one has
// WODBuster's countdown to "opensAt" (as seen at 22:25 Madrid), later ones are closed with no countdown.
function calendar(
  from: string,
  lastOpen: string,
  opensAt: number
): Record<string, unknown> {
  const days: Record<string, unknown> = {};
  const start = Date.parse(from + 'T00:00:00Z');
  const last = Date.parse(lastOpen + 'T00:00:00Z');
  for (let t = start; t <= last; t += 86400000) {
    days[new Date(t).toISOString().slice(0, 10)] = dayWithClasses;
  }
  days[new Date(last + 86400000).toISOString().slice(0, 10)] = {
    Data: [],
    SegundosHastaPublicacion:
      (opensAt - Date.parse(from + 'T21:25:00Z')) / 1000,
  };
  return days;
}

describe('waitForOpening — which day it waits for', () => {
  // 22:25 Madrid: logged in 5 min early, waiting for the 22:30 opening.
  async function watch(nowIso: string, gym: ReturnType<typeof fakeGym>) {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(nowIso));
    const logs: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((m?: unknown) => {
      logs.push(String(m));
    });
    // The opening learned/seen earlier: 22:30:00 Madrid.
    const openingAt = Date.parse(nowIso.slice(0, 10) + 'T21:30:00Z');
    const pending = waitForOpening(gym.page, openingAt);
    await vi.runAllTimersAsync();
    const opening = await pending;
    return { opening, logs: logs.join('\n') };
  }

  afterEach(() => vi.useRealTimers());

  it('2026-12-15: waits for Thursday 17, the day opening tonight, though only Mon/Tue/Wed are chosen', async () => {
    // Tue 15 and Wed 16 are open (and already booked); Thu 17 opens tonight.
    const gym = fakeGym(
      calendar('2026-12-15', '2026-12-16', Date.parse('2026-12-15T21:30:00Z')),
      ['2026-12-17']
    );
    const { opening, logs } = await watch('2026-12-15T21:25:00Z', gym);
    expect(opening.date).toBe('2026-12-17');
    expect(opening.schedule).toEqual(dayWithClasses);
    expect(gym.asked).not.toContain('2026-12-21');
    expect(logs).toMatch(
      /⏱️ 2026-12-17 opens at .*\(Spain time, WODBuster's countdown\)/
    );
    expect(logs).toMatch(/🔓 2026-12-17 (opened|is already open)/);
  });

  it('Saturday 19/12: waits for Monday 21, which opens that night', async () => {
    const gym = fakeGym(
      calendar('2026-12-19', '2026-12-20', Date.parse('2026-12-19T21:30:00Z')),
      ['2026-12-21']
    );
    const { opening, logs } = await watch('2026-12-19T21:25:00Z', gym);
    expect(opening.date).toBe('2026-12-21');
    expect(opening.schedule).toEqual(dayWithClasses);
    expect(logs).toMatch(
      /⏱️ 2026-12-21 opens at .*\(Spain time, WODBuster's countdown\)/
    );
  });

  it('Sunday 20/12: waits for Tuesday 22, the next day to open (Monday 21 opened on Saturday)', async () => {
    const gym = fakeGym(
      calendar('2026-12-20', '2026-12-21', Date.parse('2026-12-20T21:30:00Z')),
      ['2026-12-22']
    );
    const { opening, logs } = await watch('2026-12-20T21:25:00Z', gym);
    expect(opening.date).toBe('2026-12-22');
    expect(opening.schedule).toEqual(dayWithClasses);
    expect(logs).toMatch(
      /⏱️ 2026-12-22 opens at .*\(Spain time, WODBuster's countdown\)/
    );
  });

  it('Sunday 20/12: waits for Monday 21 if Monday is still the first day not open', async () => {
    const gym = fakeGym(
      calendar('2026-12-20', '2026-12-20', Date.parse('2026-12-20T21:30:00Z')),
      ['2026-12-21']
    );
    const { opening } = await watch('2026-12-20T21:25:00Z', gym);
    expect(opening.date).toBe('2026-12-21');
  });
});

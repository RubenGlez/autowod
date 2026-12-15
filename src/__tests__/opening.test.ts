import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Page } from 'puppeteer-core';
import { waitForOpening } from '../services/api';
import { POLL_EVERY_MS, POLL_LEAD_MS } from '../services/timing';
import { ReservationPreferences } from '../types';

const ORIGIN = 'https://osadia.wodbuster.com';
const RESERVATIONS = ORIGIN + '/athlete/reservas.aspx';

const at1930 = { time: '19:30', className: null, raw: '19:30' };
const everyDay: ReservationPreferences = {
  monday: at1930,
  tuesday: at1930,
  wednesday: at1930,
  thursday: at1930,
  friday: at1930,
  saturday: at1930,
  sunday: at1930,
};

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
  const opening = await waitForOpening(fake.page, everyDay, {
    waitUntil: soon(),
    covered: new Set(),
  });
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

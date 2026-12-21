import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Page } from 'playwright-core';
import { bookViaApi, findNextOpening } from '../services/api';
import { ReservationPreferences } from '../types';

const ORIGIN = 'https://osadia.wodbuster.com';
const day = (iso: string) => String(Date.parse(iso + 'T00:00:00Z') / 1000);

const classes = (names: string[], state = 'Inscribible') => ({
  Data: [
    {
      Hora: '18:30:00',
      Valores: names.map((n, i) => ({
        TipoEstado: state,
        Valor: { Id: 100 + i, Nombre: n, HoraComienzo: '18:30:00' },
      })),
    },
  ],
});
const closed = { Data: [], SegundosHastaPublicacion: 3600 };
const json = (body: unknown) => ({
  status: 200,
  contentType: 'application/json',
  mitigated: null,
  finalUrl: ORIGIN + '/athlete/reservas.aspx',
  body: JSON.stringify(body),
});

// Answers LoadClass per day (by ticks) and accepts every booking.
function fakePage(days: Record<string, unknown>) {
  const calls: string[] = [];
  const page = {
    url: () => ORIGIN + '/athlete/reservas.aspx',
    evaluate: async (_fn: unknown, url: string) => {
      const path = url.replace(ORIGIN + '/athlete/handlers/', '');
      calls.push(path);
      if (path.startsWith('Calendario_Inscribir'))
        return json({ Res: { EsCorrecto: true } });
      const ticks = /ticks=(\d+)/.exec(path)?.[1] ?? '';
      return json(days[ticks] ?? closed);
    },
  };
  return { page: page as unknown as Page, calls };
}

const pref = (time: string, className: string | null = null) => ({
  time,
  className,
  raw: time,
});
const none: ReservationPreferences = {
  monday: null,
  tuesday: null,
  wednesday: null,
  thursday: null,
  friday: null,
  saturday: null,
  sunday: null,
};

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('bookViaApi — scanning ahead', () => {
  it('only asks about the chosen days, and stops at the first one not open', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-14T10:00:00Z')); // Monday
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { page, calls } = fakePage({
      [day('2026-12-14')]: classes(['WOD']),
      [day('2026-12-16')]: classes(['WOD']),
      // 2026-12-21 (next Monday) is closed: nothing after it is asked for.
    });
    const results = await bookViaApi(page, {
      ...none,
      monday: pref('18:30'),
      wednesday: pref('18:30'),
    });
    expect(results.map(r => r.result.date)).toEqual([
      '2026-12-14',
      '2026-12-16',
      '2026-12-21',
    ]);
    expect(results[2].result.message).toMatch(/not open for booking yet/);
    const loads = calls.filter(c => c.startsWith('LoadClass'));
    expect(loads).toHaveLength(3); // never Tuesday, Thursday…
    expect(
      calls.filter(c => c.startsWith('Calendario_Inscribir'))
    ).toHaveLength(2);
  });

  it('never books another class when the class name is not on', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-14T10:00:00Z'));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { page, calls } = fakePage({
      [day('2026-12-14')]: classes(['WOD', 'Halterofilia']),
    });
    const results = await bookViaApi(page, {
      ...none,
      monday: pref('18:30', 'Yoga'),
    });
    expect(calls.some(c => c.startsWith('Calendario_'))).toBe(false);
    expect(results[0].result.success).toBe(false);
    expect(results[0].result.problem).toMatch(
      /No "Yoga" class at 18:30 .* there is: WOD, Halterofilia\. Nothing was booked: fix the class name in MONDAY/
    );
  });

  it('books the named class', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-14T10:00:00Z'));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { page, calls } = fakePage({
      [day('2026-12-14')]: classes(['WOD', 'Halterofilia']),
    });
    const results = await bookViaApi(page, {
      ...none,
      monday: pref('18:30', 'halterofilia'),
    });
    expect(calls).toContain(
      'Calendario_Inscribir.ashx?id=101&ticks=' +
        day('2026-12-14') +
        '&connectionId='
    );
    expect(results[0].result.success).toBe(true);
  });
});

describe('findNextOpening', () => {
  it("reads WODBuster's countdown from the first day that isn't open, chosen or not", async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const now = Date.parse('2026-12-15T09:18:00Z'); // Tuesday 10:18 Madrid
    vi.setSystemTime(new Date(now));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { page, calls } = fakePage({
      [day('2026-12-15')]: classes(['WOD']),
      [day('2026-12-16')]: classes(['WOD']),
      // Thursday opens tonight at 22:30: 12h 12min from now.
      [day('2026-12-17')]: {
        Data: [],
        SegundosHastaPublicacion: 12 * 3600 + 12 * 60,
      },
    });
    const next = await findNextOpening(page);
    expect(next).toEqual({
      date: '2026-12-17',
      opensAt: Date.parse('2026-12-15T21:30:00Z'),
    });
    expect(calls).toHaveLength(3);
  });

  it('gives no time when WODBuster gives no countdown', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T09:18:00Z'));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { page } = fakePage({
      [day('2026-12-15')]: { Data: [] },
    });
    expect(await findNextOpening(page)).toEqual({
      date: '2026-12-15',
      opensAt: null,
    });
  });
});

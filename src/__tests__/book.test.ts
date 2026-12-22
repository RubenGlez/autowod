import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Page } from 'puppeteer-core';
import {
  BOOKING_RETRIES,
  bookDayViaApi,
  bookViaApi,
  findNextOpening,
} from '../services/api';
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
      [day('2026-12-14')]: classes(['WOD', 'Weights']),
    });
    const results = await bookViaApi(page, {
      ...none,
      monday: pref('18:30', 'Yoga'),
    });
    expect(calls.some(c => c.startsWith('Calendario_'))).toBe(false);
    expect(results[0].result.success).toBe(false);
    expect(results[0].result.problem).toMatch(
      /No "Yoga" class at 18:30 .* there is: WOD, Weights\. Nothing was booked: fix the class name in MONDAY/
    );
  });

  it('books the named class', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-14T10:00:00Z'));
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { page, calls } = fakePage({
      [day('2026-12-14')]: classes(['WOD', 'Weights']),
    });
    const results = await bookViaApi(page, {
      ...none,
      monday: pref('18:30', 'weights'),
    });
    expect(calls).toContain(
      'Calendario_Inscribir.ashx?id=101&ticks=' +
        day('2026-12-14') +
        '&connectionId='
    );
    expect(results[0].result.success).toBe(true);
  });
});

const CALENDAR_UPDATED =
  'Hemos actualizado el calendario. Vuelve a intentarlo. Si alguna opción sigue sin funcionar, recarga la página.';

function classDay(
  id: number,
  state = 'Inscribible',
  booked = 0
): Record<string, unknown> {
  return {
    Data: [
      {
        Hora: '18:30:00',
        Valores: [
          {
            TipoEstado: state,
            Valor: {
              Id: id,
              Nombre: 'WOD',
              HoraComienzo: '18:30:00',
              Plazas: 16,
              AtletasEntrenando: Array.from({ length: booked }, () => ({})),
            },
          },
        ],
      },
    ],
  };
}

// LoadClass answers from `loads` in order (the last one repeats). Booking
// answers from `books` in order.
function scriptedPage(loads: unknown[], books: unknown[]) {
  const calls: string[] = [];
  let loadAt = 0;
  let bookAt = 0;
  const page = {
    url: () => ORIGIN + '/athlete/reservas.aspx',
    evaluate: async (_fn: unknown, url: string) => {
      const path = url.replace(ORIGIN + '/athlete/handlers/', '');
      calls.push(path);
      if (
        path.startsWith('Calendario_Inscribir') ||
        path.startsWith('Calendario_Avisar')
      ) {
        const body = books[Math.min(bookAt, books.length - 1)];
        bookAt++;
        return json(body);
      }
      const body = loads[Math.min(loadAt, loads.length - 1)];
      loadAt++;
      return json(body);
    },
  };
  return { page: page as unknown as Page, calls };
}

describe('bookDayViaApi — try again after a calendar update', () => {
  const monday = new Date('2026-12-14T00:00:00Z');

  it('reloads the day and books with the fresh class id', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { page, calls } = scriptedPage(
      [classDay(11), classDay(99)],
      [
        { Res: { EsCorrecto: false, ErrorMsg: CALENDAR_UPDATED } },
        { Res: { EsCorrecto: true } },
      ]
    );
    const { result } = await bookDayViaApi(page, ORIGIN, monday, pref('18:30'));
    expect(result.success).toBe(true);
    expect(result.problem).toBeUndefined();
    expect(calls.filter(c => c.startsWith('LoadClass'))).toHaveLength(2);
    expect(calls).toContain(
      'Calendario_Inscribir.ashx?id=11&ticks=' +
        day('2026-12-14') +
        '&connectionId='
    );
    expect(calls).toContain(
      'Calendario_Inscribir.ashx?id=99&ticks=' +
        day('2026-12-14') +
        '&connectionId='
    );
  });

  it('treats an already-booked answer after a retry as booked', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { page } = scriptedPage(
      [classDay(11), classDay(11, 'Borrable', 1)],
      [{ Res: { EsCorrecto: false, ErrorMsg: CALENDAR_UPDATED } }]
    );
    const { result } = await bookDayViaApi(page, ORIGIN, monday, pref('18:30'));
    expect(result.state).toBe('Borrar');
    expect(result.problem).toBeUndefined();
    expect(result.message).toMatch(/already booked/);
  });

  it('treats an already-booked refusal as booked without retrying', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { page, calls } = scriptedPage(
      [classDay(11)],
      [
        {
          Res: {
            EsCorrecto: false,
            ErrorMsg: 'Ya estabas apuntado a esta clase',
          },
        },
      ]
    );
    const { result } = await bookDayViaApi(page, ORIGIN, monday, pref('18:30'));
    expect(result.state).toBe('Borrar');
    expect(
      calls.filter(c => c.startsWith('Calendario_Inscribir'))
    ).toHaveLength(1);
  });

  it('gives up after a bounded number of try-again refusals and asks later runs to retry', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const refuse = { Res: { EsCorrecto: false, ErrorMsg: CALENDAR_UPDATED } };
    const { page, calls } = scriptedPage(
      [classDay(11)],
      [refuse, refuse, refuse, refuse]
    );
    const { result } = await bookDayViaApi(page, ORIGIN, monday, pref('18:30'));
    expect(result.success).toBe(false);
    expect(result.retry).toBe(true);
    expect(result.problem).toMatch(/actualizado el calendario/);
    expect(
      calls.filter(c => c.startsWith('Calendario_Inscribir'))
    ).toHaveLength(BOOKING_RETRIES + 1);
  });

  it('does not retry a refusal that is not asking to try again', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { page, calls } = scriptedPage(
      [classDay(11)],
      [{ Res: { EsCorrecto: false, ErrorMsg: 'No te quedan bonos' } }]
    );
    const { result } = await bookDayViaApi(page, ORIGIN, monday, pref('18:30'));
    expect(result.retry).toBeUndefined();
    expect(result.problem).toMatch(/No te quedan bonos/);
    expect(
      calls.filter(c => c.startsWith('Calendario_Inscribir'))
    ).toHaveLength(1);
  });

  it('does not count a past NoPuntuable class as a booking problem', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-21T21:30:00Z')); // 22:30 Madrid
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { page, calls } = scriptedPage([classDay(7, 'NoPuntuable', 16)], []);
    const { result } = await bookDayViaApi(
      page,
      ORIGIN,
      new Date('2026-12-21T00:00:00Z'),
      pref('18:30')
    );
    expect(result.state).toBe('Finalizada');
    expect(result.problem).toBeUndefined();
    expect(result.message).toMatch(/already finished/);
    expect(calls.some(c => c.startsWith('Calendario_'))).toBe(false);
  });

  it('sends the opaque class id from LoadClass, never NaN', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const first =
      'r1_kj2_kMP1yQAsyE4' + 'A1b2C3d4E5f6G7h8I9j0'.repeat(4) + 'aaa_-01';
    const second =
      'r1_kj2_kMP1yQAsyE4' + 'A1b2C3d4E5f6G7h8I9j0'.repeat(4) + 'bbb_-02';
    const opaqueDay = (id: string, state: string) => ({
      Data: [
        {
          Hora: '18:30:00',
          Valores: [
            {
              TipoEstado: state,
              Valor: {
                Id: id,
                Nombre: 'WOD',
                HoraComienzo: '18:30:00',
                Plazas: 16,
                AtletasEntrenando: Array.from({ length: 16 }, () => ({})),
              },
            },
          ],
        },
      ],
    });
    const { page, calls } = scriptedPage(
      [opaqueDay(first, 'Avisable'), opaqueDay(second, 'Avisable')],
      [
        { Res: { EsCorrecto: false, ErrorMsg: CALENDAR_UPDATED } },
        { Res: { EsCorrecto: true } },
      ]
    );
    const { result } = await bookDayViaApi(page, ORIGIN, monday, pref('18:30'));
    expect(result.success).toBe(true);
    expect(calls.some(c => c.includes('id=NaN'))).toBe(false);
    expect(calls).toContain(
      'Calendario_Avisar.ashx?id=' +
        encodeURIComponent(first) +
        '&ticks=' +
        day('2026-12-14') +
        '&connectionId='
    );
    expect(calls).toContain(
      'Calendario_Avisar.ashx?id=' +
        encodeURIComponent(second) +
        '&ticks=' +
        day('2026-12-14') +
        '&connectionId='
    );
  });

  it('does not send a booking or waiting-list request without a usable class id', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { page, calls } = scriptedPage(
      [
        {
          Data: [
            {
              Hora: '18:30:00',
              Valores: [
                {
                  TipoEstado: 'Inscribible',
                  Valor: {
                    Nombre: 'WOD',
                    HoraComienzo: '18:30:00',
                    Plazas: 16,
                    AtletasEntrenando: [],
                  },
                },
              ],
            },
          ],
        },
      ],
      [{ Res: { EsCorrecto: true } }]
    );
    const { result } = await bookDayViaApi(page, ORIGIN, monday, pref('18:30'));
    expect(result.success).toBe(false);
    expect(result.problem).toMatch(/usable class id/);
    expect(calls.some(c => c.startsWith('Calendario_'))).toBe(false);
  });

  it('treats a waiting-list answer with no verdict as success when the day shows the athlete waiting', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const full = classDay(11, 'Avisable', 16);
    const waiting = {
      Data: [
        {
          Hora: '18:30:00',
          Valores: [
            {
              TipoEstado: '',
              BorrableAviso: true,
              Valor: {
                Id: 12,
                Nombre: 'WOD',
                HoraComienzo: '18:30:00',
                Plazas: 16,
                AtletasEntrenando: Array.from({ length: 16 }, () => ({})),
                EstadoListaEspera: { EnLista: true },
              },
            },
          ],
        },
      ],
    };
    const { page, calls } = scriptedPage(
      [full, waiting],
      [{ Data: waiting.Data, ToDay: Number(day('2026-12-14')) }]
    );
    const { result } = await bookDayViaApi(page, ORIGIN, monday, pref('18:30'));
    expect(result.success).toBe(true);
    expect(result.message).toMatch(/waiting list/);
    expect(result.problem).toBeUndefined();
    expect(calls.filter(c => c.startsWith('Calendario_Avisar'))).toHaveLength(
      1
    );
    expect(calls.filter(c => c.startsWith('LoadClass'))).toHaveLength(2);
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

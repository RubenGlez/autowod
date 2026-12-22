import { describe, expect, it } from 'vitest';
import {
  actionVerdict,
  describeActionAnswer,
  isAlreadyBookedMessage,
  isRetryableRefusal,
  isWaitlisted,
  normalizeTime,
  parseClassId,
  parseDay,
  pickClass,
  stateToButton,
} from '../services/api';

const day = {
  Data: [
    {
      Hora: '19:30:00',
      Valores: [
        {
          TipoEstado: 'Inscribible',
          Valor: {
            Id: 11,
            Nombre: 'CrossFit',
            HoraComienzo: '19:30:00',
            Plazas: 12,
            AtletasEntrenando: [{}, {}],
          },
        },
        {
          TipoEstado: 'Avisable',
          Valor: {
            Id: 12,
            Nombre: 'Endurance',
            HoraComienzo: '19:30:00',
            Plazas: 8,
            AtletasEntrenando: [],
          },
        },
      ],
    },
    {
      Hora: '09:00:00',
      Valores: {
        a: { TipoEstado: 'Borrable', Valor: { Id: 13, Nombre: 'Wod' } },
      },
    },
  ],
};

describe('booking API helpers', () => {
  it('normalizes times', () => {
    expect(normalizeTime('9:00')).toBe('09:00');
    expect(normalizeTime('19:30:00')).toBe('19:30');
    expect(normalizeTime(undefined)).toBe('');
  });

  it('parses a LoadClass day (array or object Valores)', () => {
    const classes = parseDay(day);
    expect(classes).toHaveLength(3);
    expect(classes[0]).toMatchObject({
      id: '11',
      name: 'CrossFit',
      start: '19:30',
      rawState: 'Inscribible',
      capacity: 12,
      booked: 2,
    });
    expect(classes[2]).toMatchObject({
      id: '13',
      start: '09:00',
      rawState: 'Borrable',
    });
    expect(parseDay({ Data: null })).toEqual([]);
  });

  it('picks the class by time and optional name', () => {
    const classes = parseDay(day);
    expect(pickClass(classes, '19:30', null).match?.id).toBe('11');
    expect(pickClass(classes, '19:30', 'endurance').match?.id).toBe('12');
    // A class name that isn't on at that time books nothing, and says
    // what is on instead.
    const missing = pickClass(classes, '19:30', 'Yoga');
    expect(missing.match).toBeNull();
    expect(missing.others).toEqual(['CrossFit', 'Endurance']);
    // Accents, case and spacing don't matter.
    expect(pickClass(classes, '19:30', '  ENDURÁNCE ').match?.id).toBe('12');
    expect(pickClass(classes, '9:00', null).match?.id).toBe('13');
    expect(pickClass(classes, '20:00', null).match).toBeNull();
  });

  it('maps WODBuster states onto the button texts', () => {
    expect(stateToButton('Inscribible')).toBe('Entrenar');
    expect(stateToButton('Avisable')).toBe('Avisar');
    expect(stateToButton('Borrable')).toBe('Borrar');
    expect(stateToButton('Cambiable')).toBe('Cambiar');
    expect(stateToButton('NoTarifa')).toBeNull();
    expect(stateToButton('NoPuntuable')).toBeNull();
  });

  it('recognises try-again refusals and already-booked answers', () => {
    expect(
      isRetryableRefusal(
        'Hemos actualizado el calendario. Vuelve a intentarlo. Si alguna opción sigue sin funcionar, recarga la página.'
      )
    ).toBe(true);
    expect(isRetryableRefusal('Please try again')).toBe(true);
    expect(isRetryableRefusal('No quedan plazas')).toBe(false);
    expect(isAlreadyBookedMessage('Ya estabas apuntado a esta clase')).toBe(
      true
    );
    expect(isAlreadyBookedMessage('Hemos actualizado el calendario')).toBe(
      false
    );
  });

  it('keeps an opaque LoadClass id instead of turning it into NaN', () => {
    // Shape seen on LoadClass since 2026-12-20: Valor.Id is a token, not a
    // number. Number(token) is NaN, which is what the booking URL used.
    const opaque =
      'r1_kj2_kMP1yQAsyE4' + 'A1b2C3d4E5f6G7h8I9j0'.repeat(4) + 'xyz_-09';
    expect(opaque.length).toBeGreaterThan(40);
    expect(Number(opaque)).toBeNaN();
    const parsed = parseDay({
      Data: [
        {
          Hora: '18:30:00',
          Valores: [
            {
              TipoEstado: 'Avisable',
              Valor: {
                Id: opaque,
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
    expect(parsed).toHaveLength(1);
    expect(parsed[0].id).toBe(opaque);
    expect(parsed[0].rawState).toBe('Avisable');
    expect(parseClassId(opaque)).toBe(opaque);
    expect(parseClassId(undefined)).toBe('');
    expect(parseClassId(0)).toBe('');
  });

  it('reads a waitlist answer that has no EsCorrecto verdict', () => {
    expect(actionVerdict({ Res: { EsCorrecto: true } })).toEqual({
      ok: true,
      msg: '',
    });
    expect(
      actionVerdict({
        Data: [],
        ToDay: 1,
      } as { Data: []; ToDay: number })
    ).toEqual({ ok: null, msg: '' });
    expect(
      describeActionAnswer({
        Data: [
          { Valores: [{ Valor: { AtletasEntrenando: [{ Nombre: 'Ada' }] } }] },
        ],
        Title: 'día',
      })
    ).toBe('keys=Data,Title Data=1');
    expect(
      describeActionAnswer({
        Data: [
          { Valores: [{ Valor: { AtletasEntrenando: [{ Nombre: 'Ada' }] } }] },
        ],
      })
    ).not.toMatch(/Ada/);
  });

  it('recognises a class this athlete is already waiting for', () => {
    expect(isWaitlisted({ TipoEstado: 'Avisado' })).toBe(true);
    expect(
      isWaitlisted({
        TipoEstado: '',
        BorrableAviso: true,
        Valor: { Nombre: 'WOD' },
      })
    ).toBe(true);
    expect(
      isWaitlisted({
        TipoEstado: 'Avisable',
        Valor: { EstadoListaEspera: { EnLista: true } },
      })
    ).toBe(true);
    expect(isWaitlisted({ TipoEstado: 'Avisable' })).toBe(false);
    const parsed = parseDay({
      Data: [
        {
          Hora: '18:30:00',
          Valores: [
            {
              TipoEstado: '',
              BorrableAviso: true,
              Valor: {
                Id: 'r1_wait',
                Nombre: 'WOD',
                HoraComienzo: '18:30:00',
              },
            },
          ],
        },
      ],
    });
    expect(parsed[0].waiting).toBe(true);
  });
});

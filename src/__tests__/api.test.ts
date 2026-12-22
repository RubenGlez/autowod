import { describe, expect, it } from 'vitest';
import {
  isAlreadyBookedMessage,
  isRetryableRefusal,
  normalizeTime,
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
      id: 11,
      name: 'CrossFit',
      start: '19:30',
      rawState: 'Inscribible',
      capacity: 12,
      booked: 2,
    });
    expect(classes[2]).toMatchObject({
      id: 13,
      start: '09:00',
      rawState: 'Borrable',
    });
    expect(parseDay({ Data: null })).toEqual([]);
  });

  it('picks the class by time and optional name', () => {
    const classes = parseDay(day);
    expect(pickClass(classes, '19:30', null).match?.id).toBe(11);
    expect(pickClass(classes, '19:30', 'endurance').match?.id).toBe(12);
    // A class name that isn't on at that time books nothing, and says
    // what is on instead.
    const missing = pickClass(classes, '19:30', 'Yoga');
    expect(missing.match).toBeNull();
    expect(missing.others).toEqual(['CrossFit', 'Endurance']);
    // Accents, case and spacing don't matter.
    expect(pickClass(classes, '19:30', '  ENDURÁNCE ').match?.id).toBe(12);
    expect(pickClass(classes, '9:00', null).match?.id).toBe(13);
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
});

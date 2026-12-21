import { describe, expect, it } from 'vitest';
import {
  describeSettings,
  loadSettings,
  normalizeClockTime,
  parseDaySetting,
} from '../settings';

const base = {
  EMAIL: 'me@example.com',
  PASSWORD: 'secret',
  TWO_CAPTCHA_API_KEY: 'captcha-key',
};

describe('normalizeClockTime', () => {
  it.each([
    ['18:30', '18:30'],
    ['18.30', '18:30'],
    ['18h30', '18:30'],
    ['18H30', '18:30'],
    ['18:30h', '18:30'],
    ['9:00', '09:00'],
    ['9', '09:00'],
    ['18h', '18:00'],
    [' 07:05 ', '07:05'],
    ['0:00', '00:00'],
  ])('%s -> %s', (raw, want) => {
    expect(normalizeClockTime(raw)).toBe(want);
  });

  it.each(['6pm', '18,30', '24:00', '18:60', '18:3', '1830', 'abc', ''])(
    'rejects %s',
    raw => {
      expect(normalizeClockTime(raw)).toBeNull();
    }
  );
});

describe('parseDaySetting', () => {
  it('reads time and class', () => {
    expect(parseDaySetting('MONDAY', ' 18h30 |  WOD ')).toEqual({
      preference: { time: '18:30', className: 'WOD', raw: '18h30 |  WOD' },
    });
    expect(parseDaySetting('MONDAY', '9|')).toEqual({
      preference: { time: '09:00', className: null, raw: '9|' },
    });
  });

  it('explains a time it cannot read, naming the variable and an example', () => {
    const r = parseDaySetting('TUESDAY', '6pm|WOD');
    expect('error' in r && r.error).toMatch(/TUESDAY is "6pm\|WOD"/);
    expect('error' in r && r.error).toMatch(/TUESDAY = 18:30/);
  });
});

describe('loadSettings', () => {
  it('reads the days that are set and leaves the rest empty', () => {
    const s = loadSettings({
      ...base,
      MONDAY: '18.30',
      WEDNESDAY: '20:00|Open',
    });
    expect(s.errors).toEqual([]);
    expect(s.days.monday).toMatchObject({ time: '18:30', className: null });
    expect(s.days.wednesday).toMatchObject({
      time: '20:00',
      className: 'Open',
    });
    expect(s.days.tuesday).toBeNull();
    expect(s.twoCaptchaApiKey).toBe('captcha-key');
  });

  it('reads TWO_CAPTCHA_API_KEY when it is set', () => {
    const s = loadSettings({
      ...base,
      MONDAY: '18:30',
      TWO_CAPTCHA_API_KEY: '  captcha-key  ',
    });
    expect(s.twoCaptchaApiKey).toBe('captcha-key');
    expect(s.errors).toEqual([]);
    expect(s.obsolete).toEqual([]);
  });

  it('fails without EMAIL, PASSWORD, TWO_CAPTCHA_API_KEY or any day', () => {
    const s = loadSettings({});
    expect(s.errors.join('\n')).toMatch(/EMAIL secret is missing/);
    expect(s.errors.join('\n')).toMatch(/PASSWORD secret is missing/);
    expect(s.errors.join('\n')).toMatch(
      /TWO_CAPTCHA_API_KEY secret is missing/
    );
    expect(s.errors.join('\n')).toMatch(/2captcha.com/);
    expect(s.errors.join('\n')).toMatch(/No class times are set/);
  });

  it('fails on a time it cannot read, but not for "no days" too', () => {
    const s = loadSettings({ ...base, FRIDAY: 'evening' });
    expect(s.errors).toHaveLength(1);
    expect(s.errors[0]).toMatch(/^FRIDAY is "evening"/);
  });

  it('lists old settings that are still set (from the workflow or the env)', () => {
    const s = loadSettings({
      ...base,
      MONDAY: '18:30',
      OBSOLETE_SETTINGS: ' AVAILABLE_DAYS  BOOKING_TIME ',
      BOOKING_WEEKDAY: 'sunday',
    });
    expect(s.obsolete).toEqual([
      'AVAILABLE_DAYS',
      'BOOKING_TIME',
      'BOOKING_WEEKDAY',
    ]);
    expect(s.errors).toEqual([]);
  });
});

describe('describeSettings', () => {
  it('shows days as understood and secrets only as set/missing', () => {
    const s = loadSettings({
      EMAIL: 'me@example.com',
      MONDAY: '18h30',
      TUESDAY: '20:00|WOD',
      OBSOLETE_SETTINGS: 'AVAILABLE_DAYS',
    });
    const md = describeSettings(s);
    expect(md).toContain('| Monday | 18:30 (you wrote 18h30) | any |');
    expect(md).toContain('| Tuesday | 20:00 | WOD |');
    expect(md).toContain('| Sunday | — | |');
    expect(
      describeSettings(loadSettings({ ...base, FRIDAY: '6pm' }))
    ).toContain('| Friday | ❌ 6pm (not a time) | |');
    expect(md).toContain(
      'EMAIL: ✅ set · PASSWORD: ❌ missing · TWO_CAPTCHA_API_KEY: ❌ missing'
    );
    expect(md).not.toContain('me@example.com');
    expect(md).toContain('### ❌ Fix these settings');
    expect(md).toMatch(/no longer uses AVAILABLE_DAYS\. You can delete it/);
  });
});

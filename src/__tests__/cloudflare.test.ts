import { describe, expect, it } from 'vitest';
import { viewportToScreen } from '../services/cloudflare';

describe('viewportToScreen', () => {
  it('adds the title bar and side borders to a viewport point', () => {
    expect(
      viewportToScreen(
        {
          screenX: 0,
          screenY: 0,
          outerWidth: 1280,
          outerHeight: 800,
          innerWidth: 1280,
          innerHeight: 720,
        },
        100,
        200
      )
    ).toEqual({ x: 100, y: 280 });
  });

  it('includes the window position on the virtual screen', () => {
    expect(
      viewportToScreen(
        {
          screenX: 10,
          screenY: 20,
          outerWidth: 1290,
          outerHeight: 800,
          innerWidth: 1280,
          innerHeight: 720,
        },
        30,
        40
      )
    ).toEqual({ x: 45, y: 140 });
  });
});

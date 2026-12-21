import { describe, expect, it, vi } from 'vitest';
import {
  describeChallengeParams,
  parseChallengeParams,
  solveTurnstileChallenge,
  TURNSTILE_INTERCEPTOR,
  twoCaptchaEnabled,
} from '../services/captcha';

const params = {
  websiteKey: '0x4AAAAAAAAjq6WYeRDKmebM',
  websiteURL: 'https://osadia.wodbuster.com/user',
  data: '80001aa1affffc21',
  pagedata: '3gAFo2pagedata',
  action: 'managed',
  userAgent: 'Mozilla/5.0 Chrome/159.0.0.0',
};

describe('twoCaptchaEnabled', () => {
  it('is off when the key is empty', () => {
    expect(twoCaptchaEnabled('')).toBe(false);
    expect(twoCaptchaEnabled('   ')).toBe(false);
  });

  it('is on when a key is set', () => {
    expect(twoCaptchaEnabled('abc')).toBe(true);
  });
});

describe('parseChallengeParams', () => {
  it('reads a complete intercept payload', () => {
    expect(parseChallengeParams(params)).toEqual(params);
  });

  it('rejects a payload without a sitekey', () => {
    expect(parseChallengeParams({ ...params, websiteKey: '' })).toBeNull();
    expect(parseChallengeParams(null)).toBeNull();
  });
});

describe('describeChallengeParams', () => {
  it('logs lengths and the page path, not the raw challenge blobs', () => {
    const line = describeChallengeParams(params);
    expect(line).toContain('sitekey 0x4AAAAAAAAjq6WYeRDKmebM');
    expect(line).toContain('action managed');
    expect(line).toContain('data 16 chars');
    expect(line).toContain('pagedata 14 chars');
    expect(line).toContain('page /user');
    expect(line).not.toContain(params.pagedata);
  });
});

describe('TURNSTILE_INTERCEPTOR', () => {
  it('hooks turnstile.render and keeps challenge callbacks on the page', () => {
    expect(TURNSTILE_INTERCEPTOR).toContain('window.turnstile');
    expect(TURNSTILE_INTERCEPTOR).toContain('opts.cData');
    expect(TURNSTILE_INTERCEPTOR).toContain('opts.chlPageData');
    expect(TURNSTILE_INTERCEPTOR).toContain('window.tsCallback');
    expect(TURNSTILE_INTERCEPTOR).toContain('window.__cfChallengeParams');
  });
});

describe('solveTurnstileChallenge', () => {
  it('creates a TurnstileTaskProxyless challenge task and returns the token', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        status: 200,
        text: async () => JSON.stringify({ errorId: 0, taskId: 42 }),
      })
      .mockResolvedValueOnce({
        status: 200,
        text: async () => JSON.stringify({ errorId: 0, status: 'processing' }),
      })
      .mockResolvedValueOnce({
        status: 200,
        text: async () =>
          JSON.stringify({
            errorId: 0,
            status: 'ready',
            solution: { token: 'tok-123', userAgent: params.userAgent },
          }),
      });

    const solution = await solveTurnstileChallenge('secret-key', params, {
      fetch: fetchMock as unknown as typeof fetch,
      sleep: async () => {},
    });

    expect(solution).toEqual({
      token: 'tok-123',
      userAgent: params.userAgent,
      taskId: 42,
    });

    const created = JSON.parse(fetchMock.mock.calls[0][1].body as string);
    expect(created.clientKey).toBe('secret-key');
    expect(created.task).toMatchObject({
      type: 'TurnstileTaskProxyless',
      websiteURL: params.websiteURL,
      websiteKey: params.websiteKey,
      action: 'managed',
      data: params.data,
      pagedata: params.pagedata,
      userAgent: params.userAgent,
    });
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://api.2captcha.com/createTask'
    );
  });

  it('surfaces a 2Captcha error code without echoing the API key', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      status: 200,
      text: async () =>
        JSON.stringify({
          errorId: 1,
          errorCode: 'ERROR_WRONG_USER_KEY',
        }),
    });

    await expect(
      solveTurnstileChallenge('secret-key', params, {
        fetch: fetchMock as unknown as typeof fetch,
        sleep: async () => {},
      })
    ).rejects.toThrow(/ERROR_WRONG_USER_KEY/);
  });
});

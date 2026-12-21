import { Page } from 'puppeteer-core';
import { twoCaptchaApiKey } from '../config';

// 2Captcha's Cloudflare Turnstile Challenge mode: intercept
// window.turnstile.render before the widget loads, send the captured
// parameters as TurnstileTaskProxyless, then pass the token to the
// callback Cloudflare registered. Native fetch only — no solver SDK.

const CREATE_TASK = 'https://api.2captcha.com/createTask';
const GET_RESULT = 'https://api.2captcha.com/getTaskResult';
const POLL_MS = 5000;
const SOLVE_TIMEOUT_MS = 120000;
const PARAMS_WAIT_MS = 20000;

export interface ChallengeParams {
  websiteKey: string;
  websiteURL: string;
  data?: string;
  pagedata?: string;
  action?: string;
  userAgent: string;
}

export interface TurnstileSolution {
  token: string;
  userAgent?: string;
  taskId: number;
}

interface SolverDeps {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

// Runs in the page before any of its own scripts. Challenge-mode
// turnstile.render calls carry cData / chlPageData; those must not reach
// the real widget (the values are single-use). A standalone widget with
// neither field is left alone so ordinary pages keep working.
export const TURNSTILE_INTERCEPTOR = `(() => {
  let hookedRender = null;
  const hook = () => {
    const t = window.turnstile;
    if (!t || typeof t.render !== 'function' || t.render === hookedRender) return;
    const original = t.render.bind(t);
    hookedRender = (container, options) => {
      const opts = options || {};
      if (!opts.cData && !opts.chlPageData) {
        return original(container, options);
      }
      window.tsCallback = opts.callback;
      window.__cfChallengeParams = {
        websiteKey: opts.sitekey,
        websiteURL: window.location.href,
        data: opts.cData,
        pagedata: opts.chlPageData,
        action: opts.action,
        userAgent: navigator.userAgent,
      };
      return 'foo';
    };
    t.render = hookedRender;
  };
  hook();
  setInterval(hook, 10);
})();`;

export function twoCaptchaEnabled(key: string = twoCaptchaApiKey): boolean {
  return key.trim().length > 0;
}

export function describeChallengeParams(params: ChallengeParams): string {
  const path = (() => {
    try {
      return new URL(params.websiteURL).pathname;
    } catch {
      return params.websiteURL;
    }
  })();
  return (
    'sitekey ' +
    (params.websiteKey || '(missing)') +
    ', action ' +
    (params.action || '(none)') +
    ', data ' +
    (params.data ? params.data.length + ' chars' : 'missing') +
    ', pagedata ' +
    (params.pagedata ? params.pagedata.length + ' chars' : 'missing') +
    ', page ' +
    path
  );
}

export function parseChallengeParams(raw: unknown): ChallengeParams | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  if (typeof p.websiteKey !== 'string' || !p.websiteKey) return null;
  if (typeof p.websiteURL !== 'string' || !p.websiteURL) return null;
  if (typeof p.userAgent !== 'string' || !p.userAgent) return null;
  return {
    websiteKey: p.websiteKey,
    websiteURL: p.websiteURL,
    data: typeof p.data === 'string' ? p.data : undefined,
    pagedata: typeof p.pagedata === 'string' ? p.pagedata : undefined,
    action: typeof p.action === 'string' ? p.action : undefined,
    userAgent: p.userAgent,
  };
}

async function postJson(
  url: string,
  body: unknown,
  fetchFn: typeof fetch
): Promise<Record<string, unknown>> {
  const response = await fetchFn(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new Error(
      '2Captcha returned a non-JSON answer (HTTP ' + response.status + ')'
    );
  }
}

function apiError(payload: Record<string, unknown>): string {
  const code =
    (typeof payload.errorCode === 'string' && payload.errorCode) ||
    (typeof payload.errorDescription === 'string' &&
      payload.errorDescription) ||
    'unknown error';
  return code;
}

// Submits a Cloudflare Challenge Turnstile task and waits for the token.
export async function solveTurnstileChallenge(
  apiKey: string,
  params: ChallengeParams,
  deps: SolverDeps = {}
): Promise<TurnstileSolution> {
  const fetchFn = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? (ms => new Promise(r => setTimeout(r, ms)));
  const now = deps.now ?? Date.now;

  const created = await postJson(
    CREATE_TASK,
    {
      clientKey: apiKey,
      task: {
        type: 'TurnstileTaskProxyless',
        websiteURL: params.websiteURL,
        websiteKey: params.websiteKey,
        action: params.action,
        data: params.data,
        pagedata: params.pagedata,
        userAgent: params.userAgent,
      },
    },
    fetchFn
  );
  if (created.errorId) {
    throw new Error('2Captcha createTask failed: ' + apiError(created));
  }
  const taskId = created.taskId;
  if (typeof taskId !== 'number') {
    throw new Error('2Captcha createTask returned no task id');
  }

  const started = now();
  while (now() - started < SOLVE_TIMEOUT_MS) {
    await sleep(POLL_MS);
    const result = await postJson(
      GET_RESULT,
      { clientKey: apiKey, taskId },
      fetchFn
    );
    if (result.errorId) {
      throw new Error('2Captcha getTaskResult failed: ' + apiError(result));
    }
    if (result.status !== 'ready') continue;
    const solution = result.solution as
      | { token?: unknown; userAgent?: unknown }
      | undefined;
    if (!solution || typeof solution.token !== 'string' || !solution.token) {
      throw new Error('2Captcha returned no Turnstile token');
    }
    return {
      token: solution.token,
      userAgent:
        typeof solution.userAgent === 'string' ? solution.userAgent : undefined,
      taskId,
    };
  }
  throw new Error(
    '2Captcha did not return a token within ' +
      Math.round(SOLVE_TIMEOUT_MS / 1000) +
      's'
  );
}

export async function installTurnstileInterceptor(page: Page): Promise<void> {
  if (!twoCaptchaEnabled()) return;
  await page.evaluateOnNewDocument(TURNSTILE_INTERCEPTOR);
  console.log(
    '🔑 TWO_CAPTCHA_API_KEY is set — Cloudflare challenges will be solved with 2Captcha'
  );
}

export async function readChallengeParams(
  page: Page
): Promise<ChallengeParams | null> {
  const raw = await page
    .evaluate(() => {
      return (
        (window as unknown as { __cfChallengeParams?: unknown })
          .__cfChallengeParams ?? null
      );
    })
    .catch(() => null);
  return parseChallengeParams(raw);
}

async function waitForChallengeParams(
  page: Page,
  ms: number,
  cleared: () => Promise<boolean>
): Promise<ChallengeParams | null> {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (await cleared()) return null;
    const params = await readChallengeParams(page);
    if (params) return params;
    await new Promise(r => setTimeout(r, 250));
  }
  return readChallengeParams(page);
}

async function invokeTurnstileCallback(
  page: Page,
  token: string
): Promise<boolean> {
  return page
    .evaluate((value: string) => {
      const cb = (window as unknown as { tsCallback?: (token: string) => void })
        .tsCallback;
      if (typeof cb !== 'function') return false;
      cb(value);
      return true;
    }, token)
    .catch(() => false);
}

async function waitUntilCleared(
  page: Page,
  ms: number,
  isChallenge: (page: Page) => Promise<boolean>
): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < ms) {
    if (!(await isChallenge(page))) return true;
    await new Promise(r => setTimeout(r, 500));
  }
  return !(await isChallenge(page));
}

// Tries to clear a Cloudflare Managed Challenge with 2Captcha. Returns
// true once the interstitial is gone. Challenge parameters are single-use,
// so a failed attempt reloads once and intercepts a fresh render.
export async function solveChallengeWith2Captcha(
  page: Page,
  isChallenge: (page: Page) => Promise<boolean>
): Promise<boolean> {
  if (!twoCaptchaEnabled()) return false;

  for (let attempt = 1; attempt <= 2; attempt++) {
    if (!(await isChallenge(page))) return true;

    const params = await waitForChallengeParams(page, PARAMS_WAIT_MS, () =>
      isChallenge(page).then(challenge => !challenge)
    );
    if (!(await isChallenge(page))) {
      console.log('✅ Cloudflare check cleared before 2Captcha was needed');
      return true;
    }
    if (!params) {
      console.log(
        '⚠️ No Turnstile challenge parameters intercepted on ' +
          new URL(page.url()).pathname +
          ' — 2Captcha cannot solve this check'
      );
      return false;
    }

    console.log(
      '🧩 Intercepted Turnstile challenge params: ' +
        describeChallengeParams(params)
    );
    console.log('📤 Submitting the Cloudflare challenge to 2Captcha...');
    const submittedAt = Date.now();
    try {
      const solution = await solveTurnstileChallenge(twoCaptchaApiKey, params);
      const seconds = Math.round((Date.now() - submittedAt) / 1000);
      console.log(
        '📥 2Captcha token received in ' +
          seconds +
          's (task ' +
          solution.taskId +
          ')'
      );
      if (solution.userAgent && solution.userAgent !== params.userAgent) {
        console.log(
          '⚠️ 2Captcha returned a different User-Agent than this browser; keeping the browser UA'
        );
      }
      const invoked = await invokeTurnstileCallback(page, solution.token);
      console.log(
        invoked
          ? '▶️ Turnstile callback invoked'
          : '⚠️ Turnstile callback was missing — token not delivered'
      );
      if (!invoked) throw new Error('Turnstile callback missing');

      const cleared = await waitUntilCleared(page, 30000, isChallenge);
      console.log(
        cleared
          ? '✅ Cloudflare cleared after the 2Captcha token'
          : '❌ Cloudflare still showing after the 2Captcha token'
      );
      if (cleared) return true;
    } catch (error) {
      console.log(
        '⚠️ 2Captcha solve failed: ' +
          (error instanceof Error ? error.message : String(error))
      );
    }

    if (attempt === 1) {
      console.log(
        '🔁 Reloading the challenge page for a fresh Turnstile render'
      );
      await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
    }
  }
  return !(await isChallenge(page));
}

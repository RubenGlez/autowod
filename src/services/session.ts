import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  scryptSync,
} from 'crypto';
import { existsSync, readFileSync, writeFileSync } from 'fs';
import type { BrowserContext, Cookie } from 'playwright-core';

// Cookies as saved in wodbuster-session.enc. Same shape as earlier Chrome
// runs, so a file written then still restores.
export interface CookieData {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires?: number;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
}

// AutoWOD remembers its browser between runs: after logging in it keeps
// WODBuster's cookies (the "remember this device" cookie and the session) in
// this file, which the workflow carries from one run to the next through the
// Actions cache. Without it every run is a brand-new browser and WODBuster
// emails the user about a "nuevo inicio de sesión" every day.
//
// Caches of a public repository can be restored by pull-request runs (forks
// included), so the file is encrypted (AES-256-GCM) with a key derived from
// the PASSWORD secret, which those runs never get. Never log cookie values.
export const SESSION_FILE = 'wodbuster-session.enc';

// Cloudflare's cookies are tied to the machine they were issued to; reusing
// them on another runner only invites a harder challenge.
const EXCLUDED = new Set(['cf_clearance', '__cf_bm']);

const FORMAT = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;

interface SessionPayload {
  v: number;
  savedAt: number;
  cookies: CookieData[];
}

export function deriveKey(password: string, email: string): Buffer {
  const salt = createHash('sha256')
    .update('autowod-session:' + email.trim().toLowerCase())
    .digest();
  return scryptSync(password, salt, 32);
}

// Layout: [format byte][12-byte IV][16-byte auth tag][ciphertext].
export function encrypt(plaintext: string, key: Buffer): Buffer {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([
    cipher.update(plaintext, 'utf-8'),
    cipher.final(),
  ]);
  return Buffer.concat([Buffer.from([FORMAT]), iv, cipher.getAuthTag(), body]);
}

// Throws on a wrong key, a tampered or truncated file, or an unknown format.
export function decrypt(data: Buffer, key: Buffer): string {
  if (data.length < 1 + IV_BYTES + TAG_BYTES || data[0] !== FORMAT) {
    throw new Error('not an AutoWOD session file');
  }
  const iv = data.subarray(1, 1 + IV_BYTES);
  const tag = data.subarray(1 + IV_BYTES, 1 + IV_BYTES + TAG_BYTES);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([
    decipher.update(data.subarray(1 + IV_BYTES + TAG_BYTES)),
    decipher.final(),
  ]).toString('utf-8');
}

function isWodbusterDomain(domain: string): boolean {
  const host = domain.replace(/^\./, '').toLowerCase();
  return host === 'wodbuster.com' || host.endsWith('.wodbuster.com');
}

// The cookies worth carrying over: WODBuster's own, not Cloudflare's, and not
// already expired. Cookies without an expiry (expires -1) are kept: the
// server decides whether the session they carry is still good.
export function keepableCookies(
  cookies: Array<Cookie | CookieData>,
  nowSeconds = Date.now() / 1000
): CookieData[] {
  return cookies
    .filter(c => isWodbusterDomain(c.domain ?? ''))
    .filter(c => !EXCLUDED.has(c.name))
    .filter(
      c =>
        !(c.expires !== undefined && c.expires > 0 && c.expires <= nowSeconds)
    )
    .map(c => {
      const data: CookieData = {
        name: c.name,
        value: c.value,
        domain: c.domain ?? '',
        path: c.path,
        secure: c.secure,
        httpOnly: c.httpOnly,
        sameSite: c.sameSite,
      };
      if (c.expires !== undefined && c.expires > 0) data.expires = c.expires;
      return data;
    });
}

export function writeSessionFile(
  cookies: CookieData[],
  key: Buffer,
  file = SESSION_FILE
): void {
  const payload: SessionPayload = { v: FORMAT, savedAt: Date.now(), cookies };
  writeFileSync(file, encrypt(JSON.stringify(payload), key));
}

// The cookies saved by an earlier run, or null when there's no usable file
// (missing, wrong key — e.g. the password changed —, corrupt). Expired
// cookies are dropped.
export function readSessionFile(
  key: Buffer,
  file = SESSION_FILE,
  nowSeconds = Date.now() / 1000
):
  | { cookies: CookieData[]; savedAt: number }
  | { cookies: null; reason: string } {
  if (!existsSync(file))
    return { cookies: null, reason: 'no saved browser yet' };
  try {
    const payload = JSON.parse(
      decrypt(readFileSync(file), key)
    ) as SessionPayload;
    if (payload?.v !== FORMAT || !Array.isArray(payload.cookies)) {
      return { cookies: null, reason: 'unknown file format' };
    }
    return {
      cookies: keepableCookies(payload.cookies, nowSeconds),
      savedAt: Number(payload.savedAt) || 0,
    };
  } catch {
    return {
      cookies: null,
      reason: "it can't be read (password changed or file damaged)",
    };
  }
}

function names(cookies: Array<{ name: string }>): string {
  return [...new Set(cookies.map(c => c.name))].join(', ') || 'none';
}

// Puts the previous run's WODBuster cookies back into the browser. Returns
// how many were restored (0 = start from scratch, as before).
export async function restoreSession(
  context: BrowserContext,
  email: string,
  password: string,
  file = SESSION_FILE
): Promise<number> {
  const saved = readSessionFile(deriveKey(password, email), file);
  if (saved.cookies === null) {
    console.log('🍪 No remembered browser to restore: ' + saved.reason + '.');
    return 0;
  }
  if (saved.cookies.length === 0) {
    console.log(
      '🍪 The remembered browser had no cookies left — starting fresh.'
    );
    return 0;
  }
  try {
    await context.addCookies(saved.cookies);
  } catch (error) {
    console.log(
      "🍪 Couldn't restore the remembered browser (" +
        (error instanceof Error ? error.message : String(error)) +
        ') — starting fresh.'
    );
    return 0;
  }
  const savedAt = saved.savedAt ? new Date(saved.savedAt).toISOString() : '?';
  console.log(
    '🍪 Restored the remembered browser from ' +
      savedAt +
      ' (cookies: ' +
      names(saved.cookies) +
      ').'
  );
  return saved.cookies.length;
}

// Saves the browser's WODBuster cookies (encrypted) for the next run. Never
// throws: remembering the browser is a nicety, not part of booking.
export async function saveSession(
  context: BrowserContext,
  email: string,
  password: string,
  file = SESSION_FILE
): Promise<void> {
  try {
    const all = await context.cookies();
    const cookies = keepableCookies(all);
    if (cookies.length === 0) {
      console.log(
        '🍪 No WODBuster cookies to remember (seen: ' + names(all) + ').'
      );
      return;
    }
    writeSessionFile(cookies, deriveKey(password, email), file);
    console.log(
      '🍪 Remembered this browser for the next run (encrypted; cookies: ' +
        names(cookies) +
        '; all cookies seen: ' +
        names(all) +
        ').'
    );
  } catch (error) {
    console.log(
      "🍪 Couldn't remember this browser (" +
        (error instanceof Error ? error.message : String(error)) +
        ').'
    );
  }
}

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import type { CookieData } from 'puppeteer-core';
import {
  decrypt,
  deriveKey,
  encrypt,
  keepableCookies,
  readSessionFile,
  writeSessionFile,
} from '../services/session';

const NOW = 1_800_000_000; // seconds
const key = deriveKey('s3cret-password', 'Daren@Example.com');

function cookie(name: string, extra: Partial<CookieData> = {}): CookieData {
  return {
    name,
    value: 'v-' + name,
    domain: '.wodbuster.com',
    path: '/',
    ...extra,
  };
}

describe('session encryption', () => {
  it('round-trips with the same password and email', () => {
    const data = encrypt('hello', key);
    expect(
      decrypt(data, deriveKey('s3cret-password', ' daren@example.com '))
    ).toBe('hello');
  });

  it('does not store the plaintext', () => {
    expect(encrypt('very-secret-cookie', key).toString('latin1')).not.toContain(
      'very-secret-cookie'
    );
  });

  it('fails with another password', () => {
    const data = encrypt('hello', key);
    expect(() =>
      decrypt(data, deriveKey('other', 'daren@example.com'))
    ).toThrow();
  });

  it('fails with another email', () => {
    const data = encrypt('hello', key);
    expect(() =>
      decrypt(data, deriveKey('s3cret-password', 'someone@else.com'))
    ).toThrow();
  });

  it('fails on a tampered file', () => {
    const data = encrypt('hello', key);
    data[data.length - 1] ^= 1;
    expect(() => decrypt(data, key)).toThrow();
  });
});

describe('keepableCookies', () => {
  it('keeps only unexpired WODBuster cookies that are not Cloudflare ones', () => {
    const kept = keepableCookies(
      [
        cookie('.WBAuth', { expires: -1 }),
        cookie('device', { domain: 'wodbuster.com', expires: NOW + 3600 }),
        cookie('gym', { domain: 'osadia.wodbuster.com' }),
        cookie('old', { expires: NOW - 1 }),
        cookie('cf_clearance', { expires: NOW + 3600 }),
        cookie('__cf_bm', { expires: NOW + 3600 }),
        cookie('other', { domain: '.example.com' }),
        cookie('lookalike', { domain: 'notwodbuster.com' }),
      ],
      NOW
    );
    expect(kept.map(c => c.name)).toEqual(['.WBAuth', 'device', 'gym']);
    expect(kept[0].expires).toBeUndefined();
    expect(kept[1].expires).toBe(NOW + 3600);
  });
});

describe('session file', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'autowod-session-'));
    file = join(dir, 'wodbuster-session.enc');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reads back what was written, without expired cookies', () => {
    writeSessionFile(
      [
        cookie('.WBAuth'),
        cookie('device', { expires: NOW + 60 }),
        cookie('stale', { expires: NOW + 10 }),
      ],
      key,
      file
    );
    expect(readFileSync(file).toString('latin1')).not.toContain('v-device');
    const saved = readSessionFile(key, file, NOW + 30);
    expect(saved.cookies?.map(c => c.name)).toEqual(['.WBAuth', 'device']);
    expect(saved.cookies?.[1].value).toBe('v-device');
  });

  it('ignores a missing file', () => {
    expect(readSessionFile(key, file, NOW).cookies).toBeNull();
  });

  it('ignores a file encrypted with another password', () => {
    writeSessionFile(
      [cookie('.WBAuth')],
      deriveKey('old-password', 'daren@example.com'),
      file
    );
    expect(readSessionFile(key, file, NOW).cookies).toBeNull();
  });

  it('ignores a corrupt file', () => {
    writeFileSync(file, 'not encrypted at all');
    expect(readSessionFile(key, file, NOW).cookies).toBeNull();
  });

  it('ignores an encrypted file that is not a session', () => {
    writeFileSync(file, encrypt('{"hello":1}', key));
    expect(readSessionFile(key, file, NOW).cookies).toBeNull();
    writeFileSync(file, encrypt('not json', key));
    expect(readSessionFile(key, file, NOW).cookies).toBeNull();
  });
});

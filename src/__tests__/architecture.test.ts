import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const SRC = join(__dirname, '..');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === '__tests__' ? [] : sourceFiles(path);
    }
    return path.endsWith('.ts') ? [path] : [];
  });
}

const files = sourceFiles(SRC).map(path => ({
  name: relative(SRC, path),
  text: readFileSync(path, 'utf-8'),
}));

describe('architecture rules', () => {
  it('only src/settings.ts reads the user settings from the environment', () => {
    const userSetting =
      /\benv(?:\.(?:EMAIL|PASSWORD|MONDAY|TUESDAY|WEDNESDAY|THURSDAY|FRIDAY|SATURDAY|SUNDAY)\b|\[)/;
    const offenders = files
      .filter(f => f.name !== 'settings.ts' && userSetting.test(f.text))
      .map(f => f.name);
    expect(
      offenders,
      'user settings (EMAIL, PASSWORD, MONDAY..SUNDAY) are read only in src/settings.ts'
    ).toEqual([]);
  });

  it('every waitForNetworkIdle call has a 5s timeout and swallows the timeout', () => {
    // WODBuster keeps long-polling connections open, so the network never goes idle.
    const allowed =
      /waitForNetworkIdle\(\{ timeout: 5000 \}\)\.catch\(\(\) => \{\}\)/;
    const offenders = files.flatMap(f =>
      f.text
        .split('\n')
        .filter(
          line => line.includes('waitForNetworkIdle') && !allowed.test(line)
        )
        .map(line => `${f.name}: ${line.trim()}`)
    );
    expect(
      offenders,
      'waitForNetworkIdle must be called as waitForNetworkIdle({ timeout: 5000 }).catch(() => {})'
    ).toEqual([]);
  });

  it('daily-reservation.yml books on ubuntu-24.04, whose Google Chrome still clears Cloudflare', () => {
    const workflow = readFileSync(
      join(__dirname, '../../.github/workflows/daily-reservation.yml'),
      'utf-8'
    );
    const runners = [...workflow.matchAll(/^\s*runs-on:\s*(\S+)/gm)].map(
      m => m[1]
    );
    expect(runners).toEqual(['ubuntu-24.04', 'ubuntu-24.04']);
  });

  it('src/gate.ts imports only node: builtins so the gate job needs no install', () => {
    const gate = files.find(f => f.name === 'gate.ts')!;
    const specifiers = [
      ...gate.text.matchAll(
        /^\s*(?:import|export)\b[^'"]*from\s+['"]([^'"]+)['"]/gm
      ),
    ].map(m => m[1]);
    const offenders = specifiers.filter(s => !s.startsWith('node:'));
    expect(
      offenders,
      'src/gate.ts runs on plain Node without pnpm install: import only node: builtins'
    ).toEqual([]);
  });
});

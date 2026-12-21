import { spawn, spawnSync, ChildProcess } from 'child_process';

// Gives Chrome a virtual screen (Xvfb) on GitHub's Linux runners, so it runs
// with a real window: headless Chrome is what Cloudflare's security check in
// front of WODBuster stops. Started from here rather than from the workflow so
// forks pick it up with a plain "Sync fork". Returns a stop function, or null
// when there is already a screen or Xvfb isn't installed (then Chrome runs
// headless, as before).
export async function startVirtualDisplay(): Promise<(() => void) | null> {
  if (process.platform !== 'linux' || process.env.DISPLAY) return null;
  if (spawnSync('which', ['Xvfb']).status !== 0) {
    console.log('🖥️ Xvfb not installed — running Chrome headless.');
    return null;
  }

  const display = ':' + (90 + Math.floor(Math.random() * 9));
  const xvfb: ChildProcess = spawn(
    'Xvfb',
    [display, '-screen', '0', '1280x800x24', '-nolisten', 'tcp'],
    { stdio: 'ignore' }
  );
  const exited = await new Promise<boolean>(resolve => {
    xvfb.once('exit', () => resolve(true));
    xvfb.once('error', () => resolve(true));
    setTimeout(() => resolve(false), 1500);
  });
  if (exited) {
    console.log('🖥️ Xvfb did not start — running Chrome headless.');
    return null;
  }

  process.env.DISPLAY = display;
  console.log('🖥️ Virtual screen ' + display + ' started for Chrome.');
  ensureXdotool();
  return () => {
    xvfb.kill();
  };
}

// GitHub's Ubuntu images ship Xvfb but not xdotool. The Cloudflare helper
// uses xdotool for an OS-level click on the Turnstile box.
function ensureXdotool(): void {
  if (spawnSync('which', ['xdotool']).status === 0) return;
  console.log('🖱️ Installing xdotool for the Cloudflare checkbox click...');
  spawnSync('sudo', ['apt-get', 'update'], { stdio: 'inherit' });
  const installed = spawnSync('sudo', ['apt-get', 'install', '-y', 'xdotool'], {
    stdio: 'inherit',
  });
  if (installed.status !== 0 || spawnSync('which', ['xdotool']).status !== 0) {
    console.log(
      '⚠️ xdotool is not available — Cloudflare clicks will use the browser mouse.'
    );
  }
}

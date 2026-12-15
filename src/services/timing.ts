// Timing helpers for booking on the second a day opens.

// Log in and get past Cloudflare this long before the booking time, so the
// booking request itself only has to wait for WODBuster.
export const PREWARM_MS = 5 * 60 * 1000;

// WODBuster tells us how many seconds are left until a day opens
// (SegundosHastaPublicacion). Trust that over our own clock when the two
// agree to within this much with the opening learned in earlier runs. A
// countdown that points elsewhere is for another day (WODBuster only counts
// down to the next day to open), so the learned time wins then.
export const SYNC_TOLERANCE_MS = 15 * 60 * 1000;

// Start asking whether the day is open this long before the expected second
// (the countdown comes in whole seconds), and keep asking this often…
export const POLL_LEAD_MS = 1500;
// 750 ms keeps the checks close to the opening second (at most ~0.75 s
// late) without hammering WODBuster: ~85 calls in 60 s instead of ~240 at
// 250 ms, which could make Cloudflare challenge us right before booking.
export const POLL_EVERY_MS = 750;
// …for at most this long after it.
export const POLL_FOR_MS = 60 * 1000;

export function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));
}

// Sleeps until an epoch time. Long waits go in chunks so a sleeping laptop or
// timer drift can't push the wake-up late.
export async function sleepUntil(epochMs: number): Promise<void> {
  for (;;) {
    const left = epochMs - Date.now();
    if (left <= 0) return;
    await sleep(Math.min(left, 60 * 1000));
  }
}

export function parseWaitUntil(value: string | undefined): number | null {
  const seconds = Number(value);
  return value && Number.isFinite(seconds) && seconds > 0
    ? seconds * 1000
    : null;
}

export interface OpeningPlan {
  targetMs: number;
  synced: boolean; // true when the target comes from WODBuster's countdown
}

export function planOpening(
  nowMs: number,
  waitUntilMs: number,
  secondsUntilPublication: number | null | undefined
): OpeningPlan {
  if (
    typeof secondsUntilPublication === 'number' &&
    secondsUntilPublication > 0
  ) {
    const server = nowMs + secondsUntilPublication * 1000;
    if (Math.abs(server - waitUntilMs) <= SYNC_TOLERANCE_MS) {
      return { targetMs: server, synced: true };
    }
  }
  return { targetMs: waitUntilMs, synced: false };
}

// The day that just opened goes first (it's the one everybody is racing
// for), then the rest in calendar order.
export function orderDates<T extends { date: string }>(
  days: T[],
  first?: string | null
): T[] {
  const lead = first ? days.filter(d => d.date === first) : [];
  return [...lead, ...days.filter(d => d.date !== first)];
}

// "22:30:00.137" in Madrid, for the run log.
export function madridClock(epochMs: number): string {
  const hms = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Madrid',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  }).format(new Date(epochMs));
  const ms = ((epochMs % 1000) + 1000) % 1000;
  return hms + '.' + String(Math.floor(ms)).padStart(3, '0');
}

// The gym books on Madrid's calendar, but runners live in UTC. Between
// midnight in Madrid and midnight UTC (1-2h, depending on DST) the UTC date is
// still "yesterday", so anything that asks "what day is it?" must ask Madrid.
const GYM_TIME_ZONE = 'Europe/Madrid';

const MADRID_CLOCK = new Intl.DateTimeFormat('en-GB', {
  timeZone: GYM_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function madridParts(at: Date): { date: string; time: string } {
  const parts = MADRID_CLOCK.formatToParts(at);
  const get = (type: string) => parts.find(p => p.type === type)?.value ?? '';
  return {
    date: get('year') + '-' + get('month') + '-' + get('day'),
    time: get('hour') + ':' + get('minute'),
  };
}

// Epoch ms of HH:MM on a Madrid calendar date (DST included).
export function madridClassStart(date: string, time: string): number {
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const asUtc = Date.UTC(y, mo - 1, d, h, mi);
  let guess = asUtc;
  for (let i = 0; i < 2; i++) {
    const p = madridParts(new Date(guess));
    const [py, pmo, pd] = p.date.split('-').map(Number);
    const [ph, pmi] = p.time.split(':').map(Number);
    const shownAsUtc = Date.UTC(py, pmo - 1, pd, ph, pmi);
    guess += asUtc - shownAsUtc;
  }
  return guess;
}

// True when that class's start (Spain time) is already in the past.
export function classHasStarted(
  date: string,
  time: string,
  now: Date = new Date()
): boolean {
  return madridClassStart(date, time) <= now.getTime();
}

// Today's date in Madrid, as a Date at 00:00 UTC of that calendar day. That's
// the shape WODBuster's reservas.aspx?t=<seconds> and our ISO state keys use.
export function gymToday(now: Date = new Date()): Date {
  const [year, month, day] = new Intl.DateTimeFormat('en-CA', {
    timeZone: GYM_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .format(now)
    .split('-')
    .map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

/** Which daily recap is due for a reader, from their timezone and delivery time.
 * Same rules as the website's recap history (netlify/functions/_shared/daily-briefing.ts). */

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timezone: string): Intl.DateTimeFormat {
  let result = formatters.get(timezone);
  if (!result) {
    result = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    formatters.set(timezone, result);
  }
  return result;
}

function localParts(ms: number, timezone: string): { day: string; time: string; naive: number } {
  const parts = Object.fromEntries(formatter(timezone).formatToParts(new Date(ms)).map(p => [p.type, p.value]));
  const day = `${parts.year}-${parts.month}-${parts.day}`, time = `${parts.hour}:${parts.minute}`;
  return { day, time, naive: Date.parse(`${day}T${time}:00Z`) };
}

export function addDay(day: string, n: number): string {
  return new Date(Date.parse(day + 'T12:00:00Z') + n * 86_400_000).toISOString().slice(0, 10);
}

/** The instant a local wall-clock time happens. Repeated times use the first
 * occurrence; skipped times (DST gaps) use the next valid minute. */
export function localCutoff(day: string, time: string, timezone: string): string {
  if (!DAY.test(day) || !TIME.test(time)) throw new Error('Invalid recap time');
  const target = Date.parse(`${day}T${time}:00Z`), offsets = new Set<number>();
  for (const hours of [-36, -12, 0, 12, 36]) {
    const probe = target + hours * 3_600_000;
    offsets.add(localParts(probe, timezone).naive - probe);
  }
  const exact = [...offsets].map(offset => target - offset).filter(candidate => {
    const parts = localParts(candidate, timezone);
    return parts.day === day && parts.time === time;
  });
  if (exact.length) return new Date(Math.min(...exact)).toISOString();
  for (let candidate = target - 36 * 3_600_000; candidate <= target + 36 * 3_600_000; candidate += 60_000) {
    const parts = localParts(candidate, timezone);
    if (parts.day > day || (parts.day === day && parts.time >= time)) return new Date(candidate).toISOString();
  }
  throw new Error('Recap time cannot be resolved');
}

export interface Cycle { localDate: string; periodStart: string; cutoffAt: string }

/** The most recent recap that is due at `now`: the day whose delivery time has passed. */
export function dueCycle(now: number, timezone: string, deliveryTime: string): Cycle {
  const localDay = localParts(now, timezone).day;
  const today = localCutoff(localDay, deliveryTime, timezone);
  const day = Date.parse(today) <= now ? localDay : addDay(localDay, -1);
  return {
    localDate: day,
    cutoffAt: localCutoff(day, deliveryTime, timezone),
    periodStart: localCutoff(addDay(day, -1), deliveryTime, timezone),
  };
}

export function validTimezone(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 64) return false;
  try { formatter(value); return true; } catch { return false; }
}

export const validDeliveryTime = (value: unknown): value is string => typeof value === 'string' && TIME.test(value);

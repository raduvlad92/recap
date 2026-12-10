/** How the owner's Pipeline v2 queue drains itself. The checker rejects a borderline item that nobody
 * decided within its time limit, and the oldest one when the queue is over its cap. Those verdicts carry
 * EXPIRED_REASON (pipeline/services/checker/src/expiry.ts, the same text and defaults). */
import type { database } from './admin-data';

type DB = ReturnType<typeof database>;

export const EXPIRED_REASON = 'expired, low confidence';

export interface ReviewExpiryLimits { maxAgeHours: number; cap: number }
export interface ExpiredCounts { expired: number; expiredLast24h: number }
export type ReviewExpiry = ReviewExpiryLimits & ExpiredCounts;

/** The limits from the checker's settings, with the checker's own defaults and bounds. */
export function expiryLimits(settings: unknown): ReviewExpiryLimits {
  const value = (key: string, fallback: number, min: number, max: number) => {
    const n = Number((settings as Record<string, unknown> | null | undefined)?.[key]);
    return Number.isFinite(n) && n >= min && n <= max ? n : fallback;
  };
  return { maxAgeHours: value('reviewMaxAgeHours', 24, 1, 720), cap: Math.floor(value('reviewQueueCap', 5, 0, 100)) };
}

/** Items the checker rejected automatically: all time and in the last 24 hours. */
export async function expiredCounts(db: DB, now: number): Promise<ExpiredCounts> {
  const count = async (since?: string) => {
    let query = db.from('pipeline_verdicts').select('item_id', { count: 'exact', head: true }).eq('decision_reason', EXPIRED_REASON);
    if (since) query = query.gte('owner_decided_at', since);
    const { count: n, error } = await query;
    if (error || typeof n !== 'number') throw new Error('expired review count failed');
    return n;
  };
  const [expired, expiredLast24h] = await Promise.all([count(), count(new Date(now - 24 * 3_600_000).toISOString())]);
  return { expired, expiredLast24h };
}

/** Limits and counts for the admin review screen. */
export async function reviewExpiry(db: DB, now: number): Promise<ReviewExpiry> {
  const [counts, checker] = await Promise.all([
    expiredCounts(db, now),
    db.from('pipeline_services').select('settings').eq('name', 'checker').maybeSingle(),
  ]);
  if (checker.error) throw new Error('checker settings read failed');
  return { ...expiryLimits(checker.data?.settings), ...counts };
}

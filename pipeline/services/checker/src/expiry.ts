import { numberSetting, type ServiceRow } from '../../../shared/service';

/** Saved on the verdict when the checker rejects an item the owner did not decide. */
export const EXPIRED_REASON = 'expired, low confidence';

/** One undecided borderline item in the owner's queue (pipeline_owner_review_queue). */
export interface WaitingReview { item_type: 'takeaway' | 'keyword'; item_id: string; checker_version: string; created_at: string }

export interface ReviewStore {
  /** The owner's queue, oldest first. */
  waiting(): Promise<WaitingReview[]>;
  /** Reject one item with EXPIRED_REASON if it is still undecided. False when the owner decided it first. */
  expire(review: WaitingReview, at: Date): Promise<boolean>;
}

export interface ExpiryDeps { reviews: ReviewStore; service: () => Promise<ServiceRow>; now: () => Date }

const HOUR = 3_600_000;

/** The owner's rule (4 December): items below the publish threshold may be shown to him but must never
 * pile up or block anything. Settings on the checker row, with these defaults. */
export function expirySettings(service: ServiceRow) {
  return {
    maxAgeHours: numberSetting(service, 'reviewMaxAgeHours', 24, 1, 720),
    cap: Math.floor(numberSetting(service, 'reviewQueueCap', 5, 0, 100)),
  };
}

const byAge = (a: WaitingReview, b: WaitingReview) => (Date.parse(a.created_at) || 0) - (Date.parse(b.created_at) || 0)
  || a.item_type.localeCompare(b.item_type) || a.item_id.length - b.item_id.length || a.item_id.localeCompare(b.item_id);

/** Items to reject: every one waiting longer than maxAgeHours (or with an unreadable time), then the
 * oldest of the rest until at most `cap` remain. */
export function reviewsToExpire(waiting: readonly WaitingReview[], now: Date, maxAgeHours: number, cap: number): WaitingReview[] {
  const cutoff = now.getTime() - maxAgeHours * HOUR;
  const sorted = [...waiting].sort(byAge);
  const fresh = sorted.filter(r => Date.parse(r.created_at) > cutoff);
  const old = sorted.filter(r => !(Date.parse(r.created_at) > cutoff));
  return [...old, ...fresh.slice(0, Math.max(0, fresh.length - cap))];
}

/** Runs on the checker's schedule and after each batch. No model calls and no spending. */
export async function expireOwnerReviews(deps: ExpiryDeps): Promise<{ expired: number; waiting: number }> {
  const { maxAgeHours, cap } = expirySettings(await deps.service());
  const waiting = await deps.reviews.waiting();
  const now = deps.now();
  let expired = 0;
  for (const review of reviewsToExpire(waiting, now, maxAgeHours, cap)) if (await deps.reviews.expire(review, now)) expired += 1;
  return { expired, waiting: waiting.length - expired };
}

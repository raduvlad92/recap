import { describe, expect, it } from 'vitest';
import { EXPIRED_REASON, expireOwnerReviews, expirySettings, reviewsToExpire, type WaitingReview } from '../src/expiry';
import type { ServiceRow } from '../../../shared/service';

const NOW = new Date('2026-12-10T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const item = (id: number, h: number, type: WaitingReview['item_type'] = 'keyword'): WaitingReview =>
  ({ item_type: type, item_id: String(id), checker_version: 'ck5', created_at: hoursAgo(h) });
const service = (settings: Record<string, unknown> = {}): ServiceRow => ({ name: 'checker', enabled: true, monthly_budget_usd: 3, settings });
const ids = (rows: WaitingReview[]) => rows.map(r => r.item_id);

describe('owner review expiry', () => {
  it('rejects items nobody decided within 24 hours', () => {
    expect(ids(reviewsToExpire([item(1, 25), item(2, 23), item(3, 30)], NOW, 24, 5))).toEqual(['3', '1']);
  });

  it('keeps at most five waiting: a sixth pushes out the oldest', () => {
    const waiting = [1, 2, 3, 4, 5, 6].map(n => item(n, 10 - n));
    expect(ids(reviewsToExpire(waiting, NOW, 24, 5))).toEqual(['1']);
    expect(reviewsToExpire(waiting.slice(1), NOW, 24, 5)).toEqual([]);
  });

  it('applies both rules together, oldest first, and treats an unreadable time as old', () => {
    const waiting = [item(1, 30), item(2, 1), item(3, 2), item(4, 3), item(5, 4), item(6, 5), item(7, 6), { ...item(8, 0), created_at: 'bad' }];
    expect(ids(reviewsToExpire(waiting, NOW, 24, 5))).toEqual(['8', '1', '7']);
  });

  it('reads its limits from the checker settings', () => {
    expect(expirySettings(service())).toEqual({ maxAgeHours: 24, cap: 5 });
    expect(expirySettings(service({ reviewMaxAgeHours: 48, reviewQueueCap: 10 }))).toEqual({ maxAgeHours: 48, cap: 10 });
    expect(expirySettings(service({ reviewMaxAgeHours: 0, reviewQueueCap: 'x' }))).toEqual({ maxAgeHours: 24, cap: 5 });
  });

  it('rejects with the expiry reason, and an owner decision made first wins', async () => {
    const calls: string[] = [];
    const waiting = [item(1, 30, 'takeaway'), item(2, 26), item(3, 1)];
    const result = await expireOwnerReviews({
      service: async () => service(), now: () => NOW,
      reviews: {
        waiting: async () => waiting,
        expire: async (r, at) => { calls.push(`${r.item_type}:${r.item_id}@${at.toISOString()}`); return r.item_id !== '2'; },
      },
    });
    expect(calls).toEqual([`takeaway:1@${NOW.toISOString()}`, `keyword:2@${NOW.toISOString()}`]);
    expect(result).toEqual({ expired: 1, waiting: 2 });
    expect(EXPIRED_REASON).toBe('expired, low confidence');
  });
});

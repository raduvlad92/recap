import { describe, expect, it, vi } from 'vitest';
import { createAdminHandler } from '../netlify/functions/_shared/admin-handler';
import { CollectionError } from '../netlify/functions/_shared/security';

const endpoint = 'https://app.example/api/admin?section=pipeline-reviews';
const decision = {
  action: 'pipeline_review', item_type: 'takeaway', item_id: '9007199254740993',
  checker_version: 'ck3', revision: '255', decision: 'approve',
};
const patch = (body: Record<string, unknown>) => new Request(endpoint, {
  method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

describe('pipeline owner reviews through the private admin handler', () => {
  it('rejects a reader for both listing and deciding before reaching the database', async () => {
    const db = vi.fn();
    const handler = createAdminHandler({
      authorize: async () => { throw new CollectionError(403, 'admin_required', 'Administrator access required.'); },
      db,
    });
    expect((await handler(new Request(endpoint))).status).toBe(403);
    expect((await handler(patch(decision))).status).toBe(403);
    expect(db).not.toHaveBeenCalled();
  });

  const tables = (expired: { count: number | null; error: unknown }) => {
    const query = { select: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), range: vi.fn().mockReturnThis(),
      overrideTypes: vi.fn().mockResolvedValue({ data: [], count: 21, error: null }) };
    const counts = { eq: vi.fn().mockReturnThis(), gte: vi.fn().mockReturnThis(),
      then: (resolve: (value: unknown) => unknown) => resolve(expired) };
    const verdicts = { select: vi.fn().mockReturnValue(counts) };
    const services = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: { settings: { reviewQueueCap: 4 } }, error: null }) };
    const skippedRows = [
      { video_id: 'instagram:Dgx1HFnBFfd', status: 'failed', attempts: 3, error: 'Media extraction returned invalid evidence',
        next_attempt_at: '2026-12-12T07:20:57Z', updated_at: '2026-12-11T07:20:57Z',
        pipeline_videos: { title: 'Creators Guess Tech Acronyms', url: 'https://www.instagram.com/p/Dgx1HFnBFfd/' } },
      { video_id: 'aaaaaaaaaaa', status: 'failed', attempts: 1, error: 'request expired', next_attempt_at: '2026-12-11T08:00:00Z',
        updated_at: '2026-12-11T07:00:00Z', pipeline_videos: { title: 'Retrying', url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa' } },
    ];
    const transcripts = { select: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(), gte: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(),
      overrideTypes: vi.fn().mockResolvedValue(expired.error ? { data: null, error: expired.error } : { data: skippedRows, error: null }) };
    const from = vi.fn((name: string) => name === 'pipeline_verdicts' ? verdicts : name === 'pipeline_services' ? services
      : name === 'pipeline_transcripts' ? transcripts : query);
    return { query, counts, from };
  };

  it('loads the private queue only, paginates it, and lists expired and skipped items', async () => {
    const { query, counts, from } = tables({ count: 3, error: null });
    const response = await createAdminHandler({ authorize: async () => 'owner', db: (() => ({ from })) as never })(
      new Request(endpoint + '&page=1&status=pass'),
    );
    expect(from).toHaveBeenCalledWith('pipeline_owner_review_queue');
    expect(query.range).toHaveBeenCalledWith(20, 39);
    expect(counts.eq).toHaveBeenCalledWith('decision_reason', 'expired, low confidence');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({
      pipelineReviews: [], total: 21, page: 1, pageSize: 20,
      pipelineExpiry: { maxAgeHours: 24, cap: 4, expired: 3, expiredLast24h: 3 },
      pipelineSkipped: [{
        video_id: 'instagram:Dgx1HFnBFfd', title: 'Creators Guess Tech Acronyms', url: 'https://www.instagram.com/p/Dgx1HFnBFfd/',
        reason: 'Media extraction returned invalid evidence.', attempts: 3, retry_at: '2026-12-12T07:20:57Z', updated_at: '2026-12-11T07:20:57Z',
      }],
    });
  });

  it('still loads the queue when the expiry count cannot be read', async () => {
    const { from } = tables({ count: null, error: { message: 'missing column' } });
    const response = await createAdminHandler({ authorize: async () => 'owner', db: (() => ({ from })) as never })(new Request(endpoint));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ total: 21, pipelineExpiry: null, pipelineSkipped: null });
  });

  it('persists the selected decision against the exact verdict without rounding the ID', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: true, error: null });
    const handler = createAdminHandler({ authorize: async () => 'owner', db: (() => ({ rpc })) as never });
    const response = await handler(patch(decision));
    expect(response.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('pipeline_decide_owner_review', {
      p_item_type: 'takeaway', p_item_id: '9007199254740993', p_checker_version: 'ck3', p_revision: '255', p_decision: 'approve',
    });
    expect((await response.json()).pipelineDecision).toMatchObject({ item_id: decision.item_id, decision: 'approve' });
  });

  it('refuses invalid targets and reports a stale or resolved verdict as a conflict', async () => {
    const rpc = vi.fn().mockResolvedValue({ data: false, error: null });
    const handler = createAdminHandler({ authorize: async () => 'owner', db: (() => ({ rpc })) as never });
    expect((await handler(patch({ ...decision, item_id: '9223372036854775808' }))).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
    expect((await handler(patch(decision))).status).toBe(409);
  });
});

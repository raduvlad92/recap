import { afterEach, describe, expect, it } from 'vitest';
import health from '../netlify/functions/health.mts';
import { discoverySummary, failingChecks, pipelineV2Health, resetPipelineV2HealthCache, skippedCount, type PipelineV2Facts } from '../netlify/functions/_shared/pipeline-v2-health';

const NOW = Date.parse('2026-12-08T12:00:00Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const CHANNEL = 'UC' + 'a'.repeat(22);

function healthy(): PipelineV2Facts {
  return {
    services: ['discovery', 'transcripts', 'takeaways', 'keywords', 'checker', 'recap'].map(name => ({
      name, enabled: true, monthly_budget_usd: ['discovery', 'recap'].includes(name) ? '0.0000' : '1.0000',
    })),
    channels: [{ channel_id: CHANNEL, last_checked_at: ago(10) }],
    videos: [
      { video_id: 'v1', is_short: false, discovered_at: ago(300) },
      { video_id: 'v2', is_short: true, discovered_at: ago(300) },
      { video_id: 'v3', is_short: false, discovered_at: ago(20) },
    ],
    transcripts: [{ video_id: 'v1', status: 'ready', ready_at: ago(240) }, { video_id: 'v2', status: 'short', ready_at: null }],
    checkedTakeaways: new Set(['v1']), checkedKeywords: new Set(['v1']),
    draftedTakeaways: new Set(['v1']), draftedKeywords: new Set(['v1']),
    finishedTakeaways: new Set(['v1']), finishedKeywords: new Set(['v1']),
    spend: [{ service: 'takeaways', usd: '0.40' }, { service: 'takeaways', usd: 0.3 }],
    readers: [{
      user_id: 'reader-1', settings: { timezone: 'Europe/London', deliveryTime: '07:00' },
      sources: [{ id: 's1', platform: 'YouTube', url: `https://www.youtube.com/channel/${CHANNEL}` }], followed: ['s1'],
    }],
    recaps: [{ reader_id: 'reader-1', local_date: '2026-12-08' }],
    reviews: { waiting: [{ created_at: ago(23 * 60) }, { created_at: ago(5) }], expired: 6, expiredLast24h: 2 },
  };
}

describe('Pipeline v2 health checks', () => {
  it('passes when every stage is on time', () => {
    expect(failingChecks(healthy(), NOW)).toEqual([]);
  });

  it('names each failing stage', () => {
    const facts = healthy();
    facts.channels[0]!.last_checked_at = ago(45);
    facts.transcripts = facts.transcripts.filter(t => t.video_id !== 'v1').concat({ video_id: 'v1', status: 'requested', ready_at: null });
    expect(failingChecks(facts, NOW)).toEqual(['discovery', 'transcripts']);
  });

  it('fails takeaways and keywords for a ready video that was never checked', () => {
    const facts = healthy();
    facts.checkedTakeaways = new Set();
    expect(failingChecks(facts, NOW)).toEqual(['takeaways']);
    facts.checkedKeywords = new Set();
    expect(failingChecks(facts, NOW)).toEqual(['takeaways', 'keywords']);
  });

  it('passes a video that was checked even when none of its items passed', () => {
    // Checked sets hold every video with a current verdict, published or not; v1 had all items fail.
    const facts = healthy();
    expect(facts.checkedTakeaways.has('v1')).toBe(true);
    expect(failingChecks(facts, NOW)).toEqual([]);
  });

  it('passes a video whose finished run drafted nothing, and fails one whose run never finished', () => {
    const facts = healthy();
    facts.checkedKeywords = new Set();
    facts.draftedKeywords = new Set();
    expect(failingChecks(facts, NOW)).toEqual([]);
    facts.finishedKeywords = new Set();
    expect(failingChecks(facts, NOW)).toEqual(['keywords']);
  });

  it('gives new videos time before judging them', () => {
    const facts = healthy();
    facts.transcripts[0]!.ready_at = ago(30);
    facts.checkedTakeaways = new Set();
    expect(failingChecks(facts, NOW)).toEqual([]);
  });

  it('fails the budget check when a paid service reaches its monthly budget', () => {
    const facts = healthy();
    facts.spend.push({ service: 'takeaways', usd: '0.30' });
    expect(failingChecks(facts, NOW)).toEqual(['budget']);
  });

  it('fails the recap check when a due recap is missing, but not before its time', () => {
    const facts = healthy();
    facts.recaps = [];
    expect(failingChecks(facts, NOW)).toEqual(['recap']);
    facts.readers[0]!.settings = { timezone: 'Europe/London', deliveryTime: '11:50' };
    expect(failingChecks(facts, NOW)).toEqual([]);
    facts.readers[0]!.followed = [];
    facts.readers[0]!.settings = { timezone: 'Europe/London', deliveryTime: '07:00' };
    expect(failingChecks(facts, NOW)).toEqual([]);
  });

  it('fails the review check when the owner queue piles up or an item outlives its limit', () => {
    const facts = healthy();
    facts.reviews.waiting = Array.from({ length: 6 }, () => ({ created_at: ago(5) }));
    expect(failingChecks(facts, NOW)).toEqual(['review']);
    facts.reviews.waiting = [{ created_at: ago(25 * 60) }];
    expect(failingChecks(facts, NOW)).toEqual(['review']);
    facts.services.find(s => s.name === 'checker')!.settings = { reviewMaxAgeHours: 48, reviewQueueCap: 10 };
    expect(failingChecks(facts, NOW)).toEqual([]);
    facts.reviews.waiting = Array.from({ length: 10 }, () => ({ created_at: ago(5) }));
    expect(failingChecks(facts, NOW)).toEqual([]);
  });

  it('counts a video skipped with no transcript separately instead of failing transcripts', () => {
    const facts = healthy();
    facts.videos.push({ video_id: 'instagram:Dgx1HFnBFfd', is_short: null, discovered_at: ago(300) });
    facts.transcripts.push({ video_id: 'instagram:Dgx1HFnBFfd', status: 'failed', ready_at: null, attempts: 2, next_attempt_at: ago(-60) });
    expect(failingChecks(facts, NOW)).toEqual(['transcripts']);
    expect(skippedCount(facts)).toBe(0);
    facts.transcripts.at(-1)!.attempts = 3;
    expect(failingChecks(facts, NOW)).toEqual([]);
    expect(skippedCount(facts)).toBe(1);
  });

  it('reports feed fallbacks and when the outage started, and fails discovery when a channel is unread for an hour', () => {
    const facts = healthy();
    const check = (minutes: number, status: string) => ({ at: ago(minutes), status });
    facts.channels = [
      { channel_id: CHANNEL, platform: 'youtube', last_checked_at: ago(10), check_history: [check(10, 'fallback'), check(25, 'fallback'), check(40, 'ok')] },
      { channel_id: 'UC' + 'b'.repeat(22), platform: 'youtube', last_checked_at: ago(10), check_history: [check(10, 'ok'), check(25, 'error')] },
      { channel_id: 'UC' + 'c'.repeat(22), platform: 'youtube', last_checked_at: ago(10), check_history: [check(10, 'error'), check(25, 'fallback'), check(40, 'fallback')] },
      { channel_id: 'instagram:someone', platform: 'instagram', last_checked_at: ago(600) },
    ];
    expect(discoverySummary(facts.channels)).toEqual({ channels: 3, ok: 1, fallback: 1, failing: 1, outageSince: ago(40) });
    // Reading channels from the videos page while feeds fail is not a failure; neither is a short error run.
    expect(failingChecks(facts, NOW)).toEqual([]);
    facts.channels[2]!.check_history = [check(10, 'error'), check(25, 'error'), check(40, 'error'), check(70, 'error')];
    expect(failingChecks(facts, NOW)).toEqual(['discovery']);
    expect(discoverySummary([{ channel_id: CHANNEL, last_checked_at: ago(10), check_history: [check(10, 'ok')] }]))
      .toEqual({ channels: 1, ok: 1, fallback: 0, failing: 0, outageSince: null });
  });

  it('fails a stage whose service is switched off', () => {
    const facts = healthy();
    facts.services.find(s => s.name === 'recap')!.enabled = false;
    facts.services.find(s => s.name === 'checker')!.enabled = false;
    expect(failingChecks(facts, NOW)).toEqual(['takeaways', 'keywords', 'recap']);
  });
});

describe('pipelineV2Health', () => {
  afterEach(() => resetPipelineV2HealthCache());

  it('reports unavailable instead of throwing when the database cannot be read', async () => {
    const broken = () => { throw new Error('no database'); };
    const result = await pipelineV2Health({ now: () => NOW, db: broken as never });
    expect(result).toEqual({ status: 'unavailable', failing: [], checkedAt: new Date(NOW).toISOString() });
  });

  it('reports only a status, check names, the time and the review queue counts', async () => {
    const table = (rows: unknown[]) => {
      const query: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'gte', 'limit', 'in']) query[method] = () => query;
      query.then = (resolve: (value: unknown) => unknown) => resolve({ data: rows, count: rows.length, error: null });
      return query;
    };
    const facts = healthy();
    const rows: Record<string, unknown[]> = {
      pipeline_services: facts.services, pipeline_channels: facts.channels, pipeline_videos: facts.videos,
      pipeline_spend: facts.spend, reader_workspaces: facts.readers, daily_briefings: [],
      pipeline_transcripts: facts.transcripts,
      pipeline_current_verdicts: [{ video_id: 'v1' }],
      pipeline_analysis_runs: [{ video_id: 'v1', service: 'takeaways' }, { video_id: 'v1', service: 'keywords' }],
      pipeline_owner_review_queue: facts.reviews.waiting, pipeline_verdicts: [{ item_id: 1 }],
    };
    const db = () => ({ from: (name: string) => table(rows[name] ?? []) });
    const result = await pipelineV2Health({ now: () => NOW, db: db as never });
    expect(result).toEqual({
      status: 'failing', failing: ['recap'], checkedAt: new Date(NOW).toISOString(),
      review: { waiting: 2, expired: 1, expiredLast24h: 1 }, skipped: 0,
      discovery: { channels: 1, ok: 1, fallback: 0, failing: 0, outageSince: null },
    });
  });
});

describe('/api/health', () => {
  afterEach(() => resetPipelineV2HealthCache());

  it('adds the Pipeline v2 section only when asked, and keeps answering without a database', async () => {
    const plain = await (await health(new Request('https://recap.example/api/health'))).json();
    expect(plain).not.toHaveProperty('pipelineV2');
    const response = await health(new Request('https://recap.example/api/health?pipeline=v2'));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(Object.keys(body.pipelineV2).sort()).toEqual(['checkedAt', 'failing', 'status']);
    expect(['ok', 'failing', 'unavailable']).toContain(body.pipelineV2.status);
  });
});

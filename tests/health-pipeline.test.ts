import { afterEach, describe, expect, it } from 'vitest';
import health from '../netlify/functions/health.mts';
import { pipelineChecks, pipelineSection, resetPipelineSectionCache, type PipelineFacts, type PipelineItem } from '../netlify/functions/_shared/health-pipeline';
import { resetPipelineV2HealthCache } from '../netlify/functions/_shared/pipeline-v2-health';

const NOW = Date.parse('2026-12-19T12:00:00Z');
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const item = (extra: Partial<PipelineItem> = {}): PipelineItem => ({
  is_short: false, discovered_at: ago(10),
  pipeline_transcripts: { status: 'ready', ready_at: ago(9.9), attempts: 1, next_attempt_at: null },
  pipeline_takeaways: [{ id: 1 }], pipeline_analysis_runs: [{ status: 'done' }], ...extra,
});
const healthy = (): PipelineFacts => ({
  services: [
    { name: 'checker', monthly_budget_usd: '3.0000', month_spend_usd: '2.104801' },
    { name: 'recap', monthly_budget_usd: '0.0000', month_spend_usd: 0 },
  ],
  channels: [
    { platform: 'youtube', added_at: ago(500), last_checked_at: ago(0.2), pipeline_videos: [item()] },
    { platform: 'instagram', added_at: ago(500), last_checked_at: ago(12), pipeline_videos: [item({ discovered_at: ago(60) })] },
  ],
  instagramRuns: [{ posts: 1 }, { posts: 0 }],
});

describe('pipeline health rules', () => {
  it('passes when every stage is on time', () => {
    expect(pipelineChecks(healthy(), NOW)).toEqual([]);
  });

  it('fails discovery_stale when no channel was checked in two hours, or none is enabled', () => {
    const facts = healthy();
    facts.channels[0]!.last_checked_at = ago(2.1);
    expect(pipelineChecks(facts, NOW)).toEqual(['discovery_stale']);
    facts.channels[0]!.last_checked_at = ago(1.9);
    expect(pipelineChecks(facts, NOW)).toEqual([]);
    expect(pipelineChecks({ ...facts, channels: [] }, NOW)).toEqual(['discovery_stale']);
  });

  it('fails instagram_stale when the last two Instagram runs found nothing', () => {
    const facts = healthy();
    facts.instagramRuns = [{ posts: 0 }, { posts: 0 }];
    expect(pipelineChecks(facts, NOW)).toEqual(['instagram_stale']);
    // Runs from before the count was recorded are unknown, not empty.
    facts.instagramRuns = [{ posts: 0 }, { posts: null }];
    expect(pipelineChecks(facts, NOW)).toEqual([]);
    facts.instagramRuns = [{ posts: 0 }];
    expect(pipelineChecks(facts, NOW)).toEqual([]);
  });

  it('fails instagram_stale when no Instagram item arrived in 72 hours while channels are enabled', () => {
    const facts = healthy();
    facts.channels[1]!.pipeline_videos = [item({ discovered_at: ago(73) })];
    expect(pipelineChecks(facts, NOW)).toEqual(['instagram_stale']);
    facts.channels[1]!.pipeline_videos = null;
    expect(pipelineChecks(facts, NOW)).toEqual(['instagram_stale']);
    // Newly added channels get 72 hours first, and no enabled Instagram channel means nothing to watch.
    facts.channels[1]!.added_at = ago(10);
    expect(pipelineChecks(facts, NOW)).toEqual([]);
    expect(pipelineChecks({ ...facts, channels: [facts.channels[0]!] }, NOW)).toEqual([]);
  });

  it('fails transcripts_late when an eligible item has no transcript six hours after discovery', () => {
    const facts = healthy();
    facts.channels[0]!.pipeline_videos!.push(item({ pipeline_transcripts: null, discovered_at: ago(5) }));
    expect(pipelineChecks(facts, NOW)).toEqual([]);
    facts.channels[0]!.pipeline_videos!.push(item({ pipeline_transcripts: [{ status: 'requested', ready_at: null, attempts: 1 }], discovered_at: ago(7) }));
    expect(pipelineChecks(facts, NOW)).toEqual(['transcripts_late']);
  });

  it('does not count Shorts, no-captions, members-only or skipped items as late', () => {
    const facts = healthy();
    const late = (transcript: PipelineItem['pipeline_transcripts'], extra: Partial<PipelineItem> = {}) =>
      item({ pipeline_transcripts: transcript, discovered_at: ago(30), pipeline_takeaways: [], pipeline_analysis_runs: [], ...extra });
    facts.channels[0]!.pipeline_videos!.push(
      late(null, { is_short: true }),
      late({ status: 'short', ready_at: null }),
      late({ status: 'no_captions', ready_at: null, attempts: 1, next_attempt_at: null }),
      late({ status: 'unavailable', ready_at: null, attempts: 1, next_attempt_at: null }),
      late({ status: 'failed', ready_at: null, attempts: 3, next_attempt_at: ago(-20) }),
    );
    expect(pipelineChecks(facts, NOW)).toEqual([]);
    // Still retrying after six hours is late.
    facts.channels[0]!.pipeline_videos!.push(late({ status: 'failed', ready_at: null, attempts: 2, next_attempt_at: ago(-1) }));
    expect(pipelineChecks(facts, NOW)).toEqual(['transcripts_late']);
  });

  it('fails takeaways_late when a ready item has no takeaways and no finished run six hours later', () => {
    const facts = healthy();
    const stuck = item({ pipeline_takeaways: [], pipeline_analysis_runs: [] });
    facts.channels[0]!.pipeline_videos = [stuck];
    expect(pipelineChecks(facts, NOW)).toEqual(['takeaways_late']);
    // A finished run that wrote nothing (an ad, too short) is by design.
    stuck.pipeline_analysis_runs = [{ status: 'skipped' }];
    expect(pipelineChecks(facts, NOW)).toEqual([]);
    // Six hours count from when the transcript was ready.
    stuck.pipeline_analysis_runs = [];
    stuck.pipeline_transcripts = { status: 'ready', ready_at: ago(5), attempts: 4, next_attempt_at: null };
    expect(pipelineChecks(facts, NOW)).toEqual([]);
  });

  it('ignores items older than the 48-hour window', () => {
    const facts = healthy();
    facts.channels[0]!.pipeline_videos = [item({ discovered_at: ago(49), pipeline_transcripts: null })];
    expect(pipelineChecks(facts, NOW)).toEqual([]);
  });

  it('fails over_budget when a service has spent its monthly budget, or spent with none', () => {
    const facts = healthy();
    facts.services[0]!.month_spend_usd = '3.000000';
    expect(pipelineChecks(facts, NOW)).toEqual(['over_budget']);
    facts.services[0]!.month_spend_usd = '2.99';
    facts.services[1]!.month_spend_usd = '0.01';
    expect(pipelineChecks(facts, NOW)).toEqual(['over_budget']);
  });

  it('lists every failing rule in a fixed order', () => {
    const facts = healthy();
    facts.channels[0]!.last_checked_at = ago(3);
    facts.channels[0]!.pipeline_videos = [item({ pipeline_transcripts: null }), item({ pipeline_takeaways: null, pipeline_analysis_runs: null })];
    facts.instagramRuns = [{ posts: 0 }, { posts: 0 }];
    facts.services[0]!.month_spend_usd = 4;
    expect(pipelineChecks(facts, NOW)).toEqual(['discovery_stale', 'instagram_stale', 'transcripts_late', 'takeaways_late', 'over_budget']);
  });
});

describe('pipelineSection', () => {
  afterEach(() => resetPipelineSectionCache());

  const fakeDb = (tables: Record<string, unknown[]>, seen: string[] = []) => () => ({
    from: (name: string) => {
      seen.push(name);
      const query: Record<string, unknown> = {};
      for (const method of ['select', 'eq', 'gte', 'in', 'not', 'order', 'limit', 'abortSignal']) query[method] = () => query;
      query.then = (resolve: (value: unknown) => unknown) => resolve({ data: tables[name] ?? [], error: null });
      return query;
    },
  });

  it('reads three tables once per five minutes and reports only a status and check names', async () => {
    const seen: string[] = [];
    const db = fakeDb({ pipeline_service_spend: healthy().services, pipeline_channels: healthy().channels, pipeline_social_runs: healthy().instagramRuns }, seen);
    expect(await pipelineSection({ now: () => NOW, db: db as never })).toEqual({ status: 'ok', failing: [] });
    expect(seen.sort()).toEqual(['pipeline_channels', 'pipeline_service_spend', 'pipeline_social_runs']);
    expect(await pipelineSection({ now: () => NOW + 4 * 60_000, db: db as never })).toEqual({ status: 'ok', failing: [] });
    expect(seen).toHaveLength(3);
  });

  it('reports degraded with the failing rules', async () => {
    const facts = healthy();
    facts.channels[0]!.last_checked_at = ago(3);
    const db = fakeDb({ pipeline_service_spend: facts.services, pipeline_channels: facts.channels });
    expect(await pipelineSection({ now: () => NOW, db: db as never })).toEqual({ status: 'degraded', failing: ['discovery_stale'] });
  });

  it('says unreadable instead of throwing when the database cannot be read', async () => {
    const broken = () => { throw new Error('no database'); };
    expect(await pipelineSection({ now: () => NOW, db: broken as never })).toEqual({ status: 'degraded', failing: ['unreadable'] });
  });
});

describe('/api/health', () => {
  afterEach(() => { resetPipelineSectionCache(); resetPipelineV2HealthCache(); });

  it('always has the pipeline section and answers 200 even without a database', async () => {
    const response = await health(new Request('https://recap.example/api/health'));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.pipeline).toEqual({ status: 'degraded', failing: ['unreadable'] });
    expect(body).not.toHaveProperty('pipelineV2');
  });
});

/** The `pipeline` section of plain GET /api/health: is Pipeline v2 still moving? It uses the daily
 * check's rules (PM, 19 December 2026; instagram_stale 29 December; transcripts_failing 1 January) so a
 * health poll sees when discovery, transcripts or analysis stop. Public, so it carries only a status and short
 * check names: no ids, titles, amounts, keys or emails. Four small service-role reads with a three-second limit, cached per isolate for five
 * minutes, so deploy checks that poll this endpoint never wait on the database. The fuller checks
 * stay at /api/health?pipeline=v2 (pipeline-v2-health.ts). */
import type { TranscriptAttempts } from '../../../pipeline/shared/transcript-skip';
import { database } from './admin-data';

export type PipelineCheck = 'discovery_stale' | 'instagram_stale' | 'transcripts_late' | 'transcripts_failing' | 'takeaways_late'
  | 'over_budget' | 'unreadable';
export const PIPELINE_CHECKS: readonly PipelineCheck[] = [
  'discovery_stale', 'instagram_stale', 'transcripts_late', 'transcripts_failing', 'takeaways_late', 'over_budget', 'unreadable',
];

export interface PipelineSection { status: 'ok' | 'degraded'; failing: PipelineCheck[] }

interface Transcript extends TranscriptAttempts { ready_at: string | null }

/** A video or post discovered in the last 72 hours, with what the stages made of it. */
export interface PipelineItem {
  is_short: boolean | null;
  discovered_at: string;
  /** One row per item; PostgREST embeds it as an object (an array is accepted too). */
  pipeline_transcripts: Transcript | Transcript[] | null;
  /** At most one takeaway, of any version: enough to know the item has some. */
  pipeline_takeaways: unknown[] | null;
  /** Finished (done or skipped) takeaways runs. A finished run that wrote nothing is by design
   * (an ad, or too short to summarize). */
  pipeline_analysis_runs: unknown[] | null;
}

export interface PipelineFacts {
  /** pipeline_service_spend: each service's budget and this UTC month's spend. */
  services: Array<{ name: string; monthly_budget_usd: number | string; month_spend_usd: number | string }>;
  /** Enabled channels, each with its items of the last 72 hours. */
  channels: Array<{ platform?: string; added_at?: string | null; last_checked_at: string | null; pipeline_videos: PipelineItem[] | null }>;
  /** The latest finished Instagram runs, newest first: how many attributable posts each returned
   * (null for runs from before the count was recorded). */
  instagramRuns: Array<{ posts: number | null }>;
  /** The latest YouTube transcript outcomes (not in-flight requests), newest first. */
  youtubeTranscripts: Array<{ status: string; error: string | null }>;
}

const MINUTE = 60_000, HOUR = 60 * MINUTE;
/** Discovery runs every 15 minutes. */
const DISCOVERY_STALE = 2 * HOUR;
/** Transcripts and takeaways each normally take minutes. */
const LATE = 6 * HOUR;
const LOOKBACK = 48 * HOUR;
/** Instagram is checked once a day; three days without a new post is the alarm. */
const INSTAGRAM_QUIET = 72 * HOUR;
const READ_LIMIT_MS = 3_000;
/** Final without a transcript by design: a Short, no captions, or members-only/private ('unavailable').
 * A failed item is not final, even after its last attempt (1 January 2027: a removed Apify build failed
 * every video for two days while this check counted them as skipped by design). */
const FINAL = new Set(['ready', 'short', 'no_captions', 'unavailable']);
/** Provider failures in a row that mean the transcript provider itself is down. */
const FAILURES_IN_A_ROW = 3;
/** A budget pause, reported by over_budget instead. */
const BUDGET_PAUSE = /budget reached/i;

const transcriptOf = (item: PipelineItem): Transcript | null =>
  Array.isArray(item.pipeline_transcripts) ? item.pipeline_transcripts[0] ?? null : item.pipeline_transcripts;

/** The rules that fail, from facts read at `now`. Pure, so it is tested without a database. */
export function pipelineChecks(facts: PipelineFacts, now: number): PipelineCheck[] {
  const failing = new Set<PipelineCheck>();
  const age = (value: string | null | undefined) => now - (value ? Date.parse(value) : NaN);

  // discovery_stale: no channel was checked in the last two hours.
  const newest = Math.min(...facts.channels.map(c => age(c.last_checked_at)).filter(Number.isFinite), Infinity);
  if (!(newest <= DISCOVERY_STALE)) failing.add('discovery_stale');

  // instagram_stale: the last two Instagram runs both returned no post (every channel partial or failed),
  // or no Instagram item arrived in 72 hours while Instagram channels are enabled. It cannot tell a broken
  // scraper from creators who stopped posting; either way someone should look.
  const instagram = facts.channels.filter(c => c.platform === 'instagram');
  const emptyRuns = facts.instagramRuns.length >= 2 && facts.instagramRuns.slice(0, 2).every(run => run.posts === 0);
  const established = instagram.some(c => age(c.added_at) > INSTAGRAM_QUIET);
  const arrived = instagram.some(c => (c.pipeline_videos ?? []).some(item => age(item.discovered_at) <= INSTAGRAM_QUIET));
  if (emptyRuns || (established && !arrived)) failing.add('instagram_stale');

  const items = facts.channels.flatMap(c => c.pipeline_videos ?? []).filter(item => age(item.discovered_at) <= LOOKBACK);
  for (const item of items) {
    const transcript = transcriptOf(item);
    // transcripts_late: an item that should have a transcript has none six hours after discovery, whether
    // it is still waiting or has failed (retries left or not). Shorts, no-captions and members-only items
    // are final by design.
    const final = !!transcript && FINAL.has(transcript.status);
    if (item.is_short !== true && !final && age(item.discovered_at) > LATE) failing.add('transcripts_late');
    // takeaways_late: six hours after its transcript was ready, an item has no takeaways and no
    // finished takeaways run. A finished run with no takeaways (an ad, too short) is by design.
    if (transcript?.status === 'ready' && age(transcript.ready_at) > LATE
      && !item.pipeline_takeaways?.length && !item.pipeline_analysis_runs?.length) failing.add('takeaways_late');
  }

  // transcripts_failing: the last three YouTube transcript attempts all failed, so the provider (the Apify
  // actor) is probably down. It fires on the third failure instead of waiting six hours for transcripts_late.
  const latest = facts.youtubeTranscripts.slice(0, FAILURES_IN_A_ROW);
  if (latest.length === FAILURES_IN_A_ROW && latest.every(t => t.status === 'failed' && !BUDGET_PAUSE.test(t.error ?? ''))) {
    failing.add('transcripts_failing');
  }

  // over_budget: a service has spent its whole monthly budget (it stops there), or spent with none.
  if (facts.services.some(s => {
    const spent = Number(s.month_spend_usd), budget = Number(s.monthly_budget_usd);
    return spent > 0 && spent >= budget;
  })) failing.add('over_budget');

  return PIPELINE_CHECKS.filter(check => failing.has(check));
}

type DB = ReturnType<typeof database>;

async function rows<T>(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const { data, error } = await query;
  if (error || !Array.isArray(data)) throw new Error('pipeline health read failed');
  return data as T[];
}

/** Four reads: budgets with this month's spend, enabled channels with their recent items embedded,
 * the post counts of the last two Instagram runs, and the last three YouTube transcript outcomes. */
export async function readPipelineFacts(db: DB, now: number, signal: AbortSignal): Promise<PipelineFacts> {
  const since = new Date(now - INSTAGRAM_QUIET).toISOString();
  const [services, channels, instagramRuns, youtubeTranscripts] = await Promise.all([
    rows<PipelineFacts['services'][number]>(db.from('pipeline_service_spend')
      .select('name,monthly_budget_usd,month_spend_usd').abortSignal(signal)),
    rows<PipelineFacts['channels'][number]>(db.from('pipeline_channels')
      .select('platform,added_at,last_checked_at,pipeline_videos(is_short,discovered_at,'
        + 'pipeline_transcripts(status,ready_at,attempts,next_attempt_at),pipeline_takeaways(id),pipeline_analysis_runs(status))')
      .eq('enabled', true)
      .gte('pipeline_videos.discovered_at', since)
      .eq('pipeline_videos.pipeline_analysis_runs.service', 'takeaways')
      .in('pipeline_videos.pipeline_analysis_runs.status', ['done', 'skipped'])
      .limit(1, { referencedTable: 'pipeline_videos.pipeline_takeaways' })
      .limit(1, { referencedTable: 'pipeline_videos.pipeline_analysis_runs' })
      .abortSignal(signal)),
    rows<PipelineFacts['instagramRuns'][number]>(db.from('pipeline_social_runs').select('posts')
      .eq('platform', 'instagram').not('processed_at', 'is', null).order('check_date', { ascending: false }).limit(2)
      .abortSignal(signal)),
    // YouTube ids have no platform prefix; social posts are `instagram:…`, `x:…` and so on.
    rows<PipelineFacts['youtubeTranscripts'][number]>(db.from('pipeline_transcripts').select('status,error')
      .not('video_id', 'like', '%:%').neq('status', 'requested').order('updated_at', { ascending: false }).limit(FAILURES_IN_A_ROW)
      .abortSignal(signal)),
  ]);
  return { services, channels, instagramRuns, youtubeTranscripts };
}

let cached: { until: number; value: PipelineSection } | null = null;

/** Never throws: when the database cannot be read in time, the section says `unreadable`. */
export async function pipelineSection(options: { now?: () => number; db?: () => DB } = {}): Promise<PipelineSection> {
  const now = (options.now ?? Date.now)();
  if (cached && now < cached.until) return cached.value;
  let value: PipelineSection, keep = 5 * MINUTE;
  try {
    const failing = pipelineChecks(await readPipelineFacts((options.db ?? database)(), now, AbortSignal.timeout(READ_LIMIT_MS)), now);
    value = { status: failing.length ? 'degraded' : 'ok', failing };
  } catch {
    value = { status: 'degraded', failing: ['unreadable'] };
    keep = MINUTE;
  }
  cached = { until: now + keep, value };
  return value;
}

export function resetPipelineSectionCache(): void { cached = null; }

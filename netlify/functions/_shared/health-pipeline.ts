/** The `pipeline` section of plain GET /api/health: is Pipeline v2 still moving? It uses the daily
 * check's four rules (PM, 19 December 2026) so a health poll sees when discovery, transcripts or
 * analysis stop. Public, so it carries only a status and short check names: no ids, titles, amounts,
 * keys or emails. Two small service-role reads with a three-second limit, cached per isolate for five
 * minutes, so deploy checks that poll this endpoint never wait on the database. The fuller checks
 * stay at /api/health?pipeline=v2 (pipeline-v2-health.ts). */
import { transcriptSkipped, type TranscriptAttempts } from '../../../pipeline/shared/transcript-skip';
import { database } from './admin-data';

export type PipelineCheck = 'discovery_stale' | 'transcripts_late' | 'takeaways_late' | 'over_budget' | 'unreadable';
export const PIPELINE_CHECKS: readonly PipelineCheck[] = ['discovery_stale', 'transcripts_late', 'takeaways_late', 'over_budget', 'unreadable'];

export interface PipelineSection { status: 'ok' | 'degraded'; failing: PipelineCheck[] }

interface Transcript extends TranscriptAttempts { ready_at: string | null }

/** A video or post discovered in the last 48 hours, with what the stages made of it. */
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
  /** Enabled channels, each with its items of the last 48 hours. */
  channels: Array<{ last_checked_at: string | null; pipeline_videos: PipelineItem[] | null }>;
}

const MINUTE = 60_000, HOUR = 60 * MINUTE;
/** Discovery runs every 15 minutes. */
const DISCOVERY_STALE = 2 * HOUR;
/** Transcripts and takeaways each normally take minutes. */
const LATE = 6 * HOUR;
const LOOKBACK = 48 * HOUR;
const READ_LIMIT_MS = 3_000;
/** Final without a transcript by design: a Short, no captions, or members-only/private ('unavailable'). */
const FINAL = new Set(['ready', 'short', 'no_captions', 'unavailable']);

const transcriptOf = (item: PipelineItem): Transcript | null =>
  Array.isArray(item.pipeline_transcripts) ? item.pipeline_transcripts[0] ?? null : item.pipeline_transcripts;

/** The rules that fail, from facts read at `now`. Pure, so it is tested without a database. */
export function pipelineChecks(facts: PipelineFacts, now: number): PipelineCheck[] {
  const failing = new Set<PipelineCheck>();
  const age = (value: string | null | undefined) => now - (value ? Date.parse(value) : NaN);

  // discovery_stale: no channel was checked in the last two hours.
  const newest = Math.min(...facts.channels.map(c => age(c.last_checked_at)).filter(Number.isFinite), Infinity);
  if (!(newest <= DISCOVERY_STALE)) failing.add('discovery_stale');

  const items = facts.channels.flatMap(c => c.pipeline_videos ?? []).filter(item => age(item.discovered_at) <= LOOKBACK);
  for (const item of items) {
    const transcript = transcriptOf(item);
    // transcripts_late: an item that should have a transcript has none six hours after discovery.
    // Shorts, no-captions and members-only items are final by design, and so is an item skipped
    // after three failed attempts (reported in ?pipeline=v2 as `skipped`, PM 11 December).
    const final = !!transcript && (FINAL.has(transcript.status) || transcriptSkipped(transcript));
    if (item.is_short !== true && !final && age(item.discovered_at) > LATE) failing.add('transcripts_late');
    // takeaways_late: six hours after its transcript was ready, an item has no takeaways and no
    // finished takeaways run. A finished run with no takeaways (an ad, too short) is by design.
    if (transcript?.status === 'ready' && age(transcript.ready_at) > LATE
      && !item.pipeline_takeaways?.length && !item.pipeline_analysis_runs?.length) failing.add('takeaways_late');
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

/** Two reads: budgets with this month's spend, and enabled channels with their recent items embedded. */
export async function readPipelineFacts(db: DB, now: number, signal: AbortSignal): Promise<PipelineFacts> {
  const since = new Date(now - LOOKBACK).toISOString();
  const [services, channels] = await Promise.all([
    rows<PipelineFacts['services'][number]>(db.from('pipeline_service_spend')
      .select('name,monthly_budget_usd,month_spend_usd').abortSignal(signal)),
    rows<PipelineFacts['channels'][number]>(db.from('pipeline_channels')
      .select('last_checked_at,pipeline_videos(is_short,discovered_at,'
        + 'pipeline_transcripts(status,ready_at,attempts,next_attempt_at),pipeline_takeaways(id),pipeline_analysis_runs(status))')
      .eq('enabled', true)
      .gte('pipeline_videos.discovered_at', since)
      .eq('pipeline_videos.pipeline_analysis_runs.service', 'takeaways')
      .in('pipeline_videos.pipeline_analysis_runs.status', ['done', 'skipped'])
      .limit(1, { referencedTable: 'pipeline_videos.pipeline_takeaways' })
      .limit(1, { referencedTable: 'pipeline_videos.pipeline_analysis_runs' })
      .abortSignal(signal)),
  ]);
  return { services, channels };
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

/** Pipeline v2 health for GET /api/health?pipeline=v2: one status, the names
 * of the checks that fail, the owner review queue's counts and the recent items
 * skipped for having no transcript. Public, so it
 * carries no reader, video or spending detail. Reads are service-role and
 * cached per isolate for five minutes. */
import { transcriptSkipped } from '../../../pipeline/shared/transcript-skip';
import { database } from './admin-data';
import { briefingCycle } from './daily-briefing';
import { expiredCounts, expiryLimits, type ExpiredCounts } from './pipeline-review-expiry';
import { followedChannels } from './reader-videos';

export type PipelineV2Check = 'discovery' | 'transcripts' | 'takeaways' | 'keywords' | 'budget' | 'recap' | 'review';
export const PIPELINE_V2_CHECKS: readonly PipelineV2Check[] = ['discovery', 'transcripts', 'takeaways', 'keywords', 'budget', 'recap', 'review'];

/** The owner's queue: items waiting now, and items the checker rejected automatically (all time, last 24 hours). */
export interface PipelineV2Review { waiting: number; expired: number; expiredLast24h: number }

export interface PipelineV2Health {
  status: 'ok' | 'failing' | 'unavailable'; failing: PipelineV2Check[]; checkedAt: string;
  /** Present when the database was read. */
  review?: PipelineV2Review;
  /** Videos and posts of the last 48 hours skipped with no transcript (pipeline/shared/transcript-skip.ts).
   * Reported on their own: they are final, so they do not fail the transcripts check. */
  skipped?: number;
  /** YouTube channels by their latest check: read from the feed (`ok`), from the videos page because the
   * feed failed (`fallback`), or not at all (`failing`). `outageSince`: when the oldest ongoing run of
   * feed failures started, from each channel's check history; null when every feed works. */
  discovery?: PipelineV2Discovery;
}

export interface PipelineV2Discovery { channels: number; ok: number; fallback: number; failing: number; outageSince: string | null }

/** One discovery check (pipeline/services/discovery/src/discovery.ts, `check_history`, newest first). */
interface CheckEntry { at?: unknown; status?: unknown }

export interface PipelineV2Facts {
  services: Array<{ name: string; enabled: boolean; monthly_budget_usd: number | string; settings?: unknown }>;
  /** Enabled channels only. */
  channels: Array<{ channel_id: string; last_checked_at: string | null; platform?: string; check_history?: unknown }>;
  /** Videos discovered in the last 48 hours. */
  videos: Array<{ video_id: string; is_short: boolean | null; discovered_at: string }>;
  /** Transcripts of those videos. */
  transcripts: Array<{ video_id: string; status: string; ready_at: string | null; attempts?: number; next_attempt_at?: string | null }>;
  /** Video IDs whose takeaways / keywords have a current check result (published or not), among the
   * recently ready ones. A post whose items all failed the check was still analysed; only items that
   * were never checked mean the stage is stuck. */
  checkedTakeaways: Set<string>;
  checkedKeywords: Set<string>;
  /** Recently ready videos with at least one drafted takeaway / keyword, in any version. */
  draftedTakeaways: Set<string>;
  draftedKeywords: Set<string>;
  /** Recently ready videos whose takeaways / keywords run finished (done or skipped). A finished run
   * that drafted nothing has nothing to check, so it is not stuck. */
  finishedTakeaways: Set<string>;
  finishedKeywords: Set<string>;
  /** Spend rows of the current UTC month. */
  spend: Array<{ service: string; usd: number | string }>;
  readers: Array<{ user_id: string; settings: unknown; sources: unknown; followed: unknown }>;
  /** Recap rows of the last three local days. */
  recaps: Array<{ reader_id: string; local_date: string }>;
  /** Undecided borderline items waiting for the owner, and automatic rejections. */
  reviews: { waiting: Array<{ created_at: string }> } & ExpiredCounts;
}

const MINUTE = 60_000, HOUR = 60 * MINUTE;
/** Discovery runs every 15 minutes. */
const DISCOVERY_STALE = 30 * MINUTE;
/** A channel whose feed and videos page have both failed for this long is not being read. */
const DISCOVERY_FAILING = HOUR;
/** A new video should have a final transcript state within two hours. */
const TRANSCRIPT_GRACE = 2 * HOUR;
/** Takeaways, keywords and their check take minutes; an hour is generous. */
const ANALYSIS_GRACE = HOUR;
/** The recap service runs every five minutes. */
const RECAP_GRACE = 15 * MINUTE;
const FINAL_TRANSCRIPT = new Set(['ready', 'short', 'no_captions', 'unavailable']);
/** The checker expires owner reviews every ten minutes. */
const EXPIRY_GRACE = 30 * MINUTE;

/** Ready transcripts old enough to have been analysed and checked, and recent enough to matter. */
function analysedTranscripts(transcripts: PipelineV2Facts['transcripts'], now: number) {
  return transcripts.filter(t => {
    const ready = t.ready_at ? Date.parse(t.ready_at) : NaN;
    return t.status === 'ready' && now - ready > ANALYSIS_GRACE && now - ready < 24 * HOUR;
  });
}

/** Recent non-Short videos and posts skipped with no transcript. */
export function skippedCount(facts: Pick<PipelineV2Facts, 'videos' | 'transcripts'>): number {
  const recent = new Set(facts.videos.filter(v => v.is_short !== true).map(v => v.video_id));
  return facts.transcripts.filter(t => recent.has(t.video_id) && transcriptSkipped(t)).length;
}

const history = (value: unknown): CheckEntry[] => Array.isArray(value) ? value.filter(e => e && typeof e === 'object') : [];

/** When the channel's current run of `kinds` checks started (the oldest entry of the run), or null. */
function runStart(entries: CheckEntry[], kinds: string[]): string | null {
  let start: string | null = null;
  for (const entry of entries) {
    if (typeof entry.status !== 'string' || !kinds.includes(entry.status) || typeof entry.at !== 'string') break;
    start = entry.at;
  }
  return start;
}

/** YouTube channels by their latest discovery check, and when the ongoing feed outage started. */
export function discoverySummary(channels: PipelineV2Facts['channels']): PipelineV2Discovery {
  const youtube = channels.filter(c => (c.platform ?? 'youtube') === 'youtube');
  const summary: PipelineV2Discovery = { channels: youtube.length, ok: 0, fallback: 0, failing: 0, outageSince: null };
  for (const channel of youtube) {
    const entries = history(channel.check_history);
    const latest = entries[0]?.status;
    if (latest === 'fallback') summary.fallback++;
    else if (latest === 'error') summary.failing++;
    else summary.ok++;
    const since = runStart(entries, ['fallback', 'error']);
    if (since && (!summary.outageSince || since < summary.outageSince)) summary.outageSince = since;
  }
  return summary;
}

/** The checks that fail, from facts read at `now`. Pure, so it is tested without a database. */
export function failingChecks(facts: PipelineV2Facts, now: number): PipelineV2Check[] {
  const failing = new Set<PipelineV2Check>();
  const service = (name: string) => facts.services.find(s => s.name === name);
  const at = (value: string | null | undefined) => value ? Date.parse(value) : NaN;

  // Discovery ran in the last 30 minutes.
  const lastChecked = Math.max(...facts.channels.map(c => at(c.last_checked_at)).filter(Number.isFinite), -Infinity);
  if (!service('discovery')?.enabled || !facts.channels.length || now - lastChecked > DISCOVERY_STALE) failing.add('discovery');
  // No YouTube channel goes unread (feed and videos page both failing) for over an hour.
  if (facts.channels.some(c => {
    const since = runStart(history(c.check_history), ['error']);
    return since !== null && now - at(since) > DISCOVERY_FAILING;
  })) failing.add('discovery');

  // Every new, non-Short video reaches a final transcript state within two hours. Skipped is final.
  const transcripts = new Map(facts.transcripts.map(t => [t.video_id, t]));
  const settled = facts.videos.filter(v => v.is_short !== true && now - at(v.discovered_at) > TRANSCRIPT_GRACE);
  const final = (t: PipelineV2Facts['transcripts'][number] | undefined) => !!t && (FINAL_TRANSCRIPT.has(t.status) || transcriptSkipped(t));
  if (!service('transcripts')?.enabled || settled.some(v => !final(transcripts.get(v.video_id)))) failing.add('transcripts');

  // Every video whose transcript became ready in the last day (and over an hour ago) has its takeaways and
  // keywords drafted and checked. A video is stuck when its drafts were never checked, or when its run never
  // finished; a finished run that drafted nothing is fine.
  const analysed = analysedTranscripts(facts.transcripts, now);
  const checker = service('checker')?.enabled;
  const stuck = (id: string, checked: Set<string>, drafted: Set<string>, finished: Set<string>) =>
    !checked.has(id) && (drafted.has(id) || !finished.has(id));
  if (!service('takeaways')?.enabled || !checker
    || analysed.some(t => stuck(t.video_id, facts.checkedTakeaways, facts.draftedTakeaways, facts.finishedTakeaways))) failing.add('takeaways');
  if (!service('keywords')?.enabled || !checker
    || analysed.some(t => stuck(t.video_id, facts.checkedKeywords, facts.draftedKeywords, facts.finishedKeywords))) failing.add('keywords');

  // No paid service has reached its monthly budget (a service stops there).
  const spent = new Map<string, number>();
  for (const row of facts.spend) spent.set(row.service, (spent.get(row.service) ?? 0) + Number(row.usd));
  if (facts.services.some(s => Number(s.monthly_budget_usd) > 0 && (spent.get(s.name) ?? 0) >= Number(s.monthly_budget_usd))) failing.add('budget');

  // Every reader who follows a collected channel has the recap that was due at least 15 minutes ago.
  const collected = new Set(facts.channels.map(c => c.channel_id));
  const recaps = new Set(facts.recaps.map(r => r.reader_id + '|' + r.local_date));
  const missingRecap = facts.readers.some(reader => {
    const settings = (reader.settings ?? {}) as { timezone?: unknown; deliveryTime?: unknown };
    if (typeof settings.timezone !== 'string' || typeof settings.deliveryTime !== 'string') return false;
    if (![...followedChannels(reader.sources, reader.followed).keys()].some(id => collected.has(id))) return false;
    let cycle;
    try { cycle = briefingCycle(now, settings.timezone, settings.deliveryTime); } catch { return false; }
    return now - Date.parse(cycle.cutoffAt) > RECAP_GRACE && !recaps.has(reader.user_id + '|' + cycle.localDate);
  });
  if (!service('recap')?.enabled || missingRecap) failing.add('recap');

  // The owner's queue drains itself: no item waits past its limit, and no more than the cap wait.
  const { maxAgeHours, cap } = expiryLimits(service('checker')?.settings);
  const waiting = facts.reviews.waiting;
  if (waiting.length > cap || waiting.some(r => !(now - at(r.created_at) <= maxAgeHours * HOUR + EXPIRY_GRACE))) failing.add('review');

  return PIPELINE_V2_CHECKS.filter(check => failing.has(check));
}

type DB = ReturnType<typeof database>;

async function read<T>(query: PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw new Error('pipeline health read failed');
  return data ?? [];
}

export async function readPipelineV2Facts(db: DB, now: number): Promise<PipelineV2Facts> {
  const since = (ms: number) => new Date(now - ms).toISOString();
  const monthStart = new Date(Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), 1)).toISOString();
  const [services, channels, videos, spend, readers, recaps] = await Promise.all([
    read<PipelineV2Facts['services'][number]>(db.from('pipeline_services').select('name,enabled,monthly_budget_usd,settings')),
    read<PipelineV2Facts['channels'][number]>(db.from('pipeline_channels').select('channel_id,platform,last_checked_at,check_history').eq('enabled', true)),
    read<PipelineV2Facts['videos'][number]>(db.from('pipeline_videos').select('video_id,is_short,discovered_at').gte('discovered_at', since(48 * HOUR)).limit(1000)),
    read<PipelineV2Facts['spend'][number]>(db.from('pipeline_spend').select('service,usd').gte('created_at', monthStart).limit(10000)),
    read<{ user_id: string; settings: unknown; sources: unknown; followed: unknown }>(db.from('reader_workspaces')
      .select('user_id,settings:state->settings,sources:state->customSources,followed:state->followedSourceIds').limit(2000)),
    read<PipelineV2Facts['recaps'][number]>(db.from('daily_briefings').select('reader_id,local_date')
      .gte('local_date', new Date(now - 3 * 24 * HOUR).toISOString().slice(0, 10)).limit(10000)),
  ]);
  const [waiting, expired] = await Promise.all([
    read<{ created_at: string }>(db.from('pipeline_owner_review_queue').select('created_at').limit(1000)),
    expiredCounts(db, now),
  ]);
  const transcripts = videos.length ? await read<PipelineV2Facts['transcripts'][number]>(db.from('pipeline_transcripts')
    .select('video_id,status,ready_at,attempts,next_attempt_at').in('video_id', videos.map(v => v.video_id))) : [];
  const analysed = analysedTranscripts(transcripts, now).map(t => t.video_id);
  const checked = (itemType: 'takeaway' | 'keyword') => read<{ video_id: string }>(db.from('pipeline_current_verdicts')
    .select('video_id').eq('item_type', itemType).in('video_id', analysed).limit(5000));
  // One embedded row per video and table is enough to know whether anything was drafted.
  const drafts = () => read<{ video_id: string; pipeline_takeaways: unknown[] | null; pipeline_keywords: unknown[] | null }>(db
    .from('pipeline_videos').select('video_id,pipeline_takeaways(id),pipeline_keywords(id)').in('video_id', analysed)
    .limit(1, { referencedTable: 'pipeline_takeaways' }).limit(1, { referencedTable: 'pipeline_keywords' }));
  const runs = () => read<{ video_id: string; service: string }>(db.from('pipeline_analysis_runs').select('video_id,service')
    .in('service', ['takeaways', 'keywords']).in('status', ['done', 'skipped']).in('video_id', analysed).limit(5000));
  const [takeaways, keywords, drafted, finished] = analysed.length
    ? await Promise.all([checked('takeaway'), checked('keyword'), drafts(), runs()]) : [[], [], [], []];
  const ids = <T extends { video_id: string }>(rows: T[], keep: (row: T) => boolean) => new Set(rows.filter(keep).map(r => r.video_id));
  return {
    services, channels, videos, transcripts, spend, readers, recaps, reviews: { waiting, ...expired },
    checkedTakeaways: ids(takeaways, () => true), checkedKeywords: ids(keywords, () => true),
    draftedTakeaways: ids(drafted, r => (r.pipeline_takeaways?.length ?? 0) > 0),
    draftedKeywords: ids(drafted, r => (r.pipeline_keywords?.length ?? 0) > 0),
    finishedTakeaways: ids(finished, r => r.service === 'takeaways'),
    finishedKeywords: ids(finished, r => r.service === 'keywords'),
  };
}

let cached: { until: number; value: PipelineV2Health } | null = null;

/** Never throws: a failed read reports "unavailable" so /api/health keeps answering. */
export async function pipelineV2Health(options: { now?: () => number; db?: () => DB } = {}): Promise<PipelineV2Health> {
  const now = (options.now ?? Date.now)();
  if (cached && now < cached.until) return cached.value;
  let value: PipelineV2Health, keep = 5 * MINUTE;
  try {
    const facts = await readPipelineV2Facts((options.db ?? database)(), now);
    const failing = failingChecks(facts, now);
    const { waiting, expired, expiredLast24h } = facts.reviews;
    value = {
      status: failing.length ? 'failing' : 'ok', failing, checkedAt: new Date(now).toISOString(),
      review: { waiting: waiting.length, expired, expiredLast24h },
      skipped: skippedCount(facts),
      discovery: discoverySummary(facts.channels),
    };
  } catch {
    value = { status: 'unavailable', failing: [], checkedAt: new Date(now).toISOString() };
    keep = MINUTE;
  }
  cached = { until: now + keep, value };
  return value;
}

export function resetPipelineV2HealthCache(): void { cached = null; }

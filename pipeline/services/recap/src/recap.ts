import { INSTAGRAM_POST_ID } from '../../../shared/instagram-media';
/** Daily recap service: at each reader's chosen local time, writes one recap of
 * the published Pipeline v2 takeaways from the channels they follow.
 * Reads reader settings and follows; writes only `daily_briefings` rows. */
import { errorMessage, log } from '../../../shared/log';
import type { ServiceRow } from '../../../shared/service';
import { SOCIAL_POST_ID, sourceChannel } from '../../../shared/source-ids';
import { transcriptSkipped } from '../../../shared/transcript-skip';
import { composeRecap, type RecapSettings, type RecapVideo, type SourceCoverage, type RecapStatus, type RecapSnapshot } from './compose';
import { dueCycle, validDeliveryTime, validTimezone, type Cycle } from './cycle';

export { youtubeChannelId as channelIdFromUrl, youtubeSourceChannel as sourceChannelId } from '../../../shared/source-ids';

export interface ReaderRow {
  user_id: string;
  updated_at: string;
  settings: unknown;
  sources: unknown;
  followed: unknown;
}
export interface ChannelRow { channel_id: string; title: string | null; last_checked_at: string | null; last_check_status: string | null }
export interface VideoRow { video_id: string; channel_id: string; title: string; url: string; published_at: string; is_short: boolean | null; instagram_complete?: boolean | null }
export interface TakeawayRow { id: number; video_id: string; version: string; position: number; text: string; quote: string; start_seconds: number | string | null }
export interface KeywordRow { video_id: string; name: string; relevance: number | string | null }
export interface TranscriptRow {
  video_id: string; status: string; text_sha256: string | null; instagram_evidence?: boolean;
  attempts?: number; next_attempt_at?: string | null;
}
export interface VerdictRow { video_id: string; verdict: string; owner_decision: string | null }
export interface RecapRow {
  reader_id: string; local_date: string; period_start: string; cutoff_at: string; status: RecapStatus;
  snapshot: RecapSnapshot; workspace_revision: string; generation: string; published_at: string | null;
}

export interface RecapStore {
  service(): Promise<ServiceRow>;
  readers(): Promise<ReaderRow[]>;
  channels(): Promise<ChannelRow[]>;
  hasRecap(readerId: string, localDate: string): Promise<boolean>;
  /** URLs of updates that earlier recaps (before `localDate`) already included. */
  includedUrls(readerId: string, localDate: string): Promise<string[]>;
  videos(channelIds: string[], afterIso: string, untilIso: string): Promise<VideoRow[]>;
  takeaways(videoIds: string[]): Promise<TakeawayRow[]>;
  keywords(videoIds: string[]): Promise<KeywordRow[]>;
  transcripts(videoIds: string[]): Promise<TranscriptRow[]>;
  postsWithoutDrafts(videoIds: string[]): Promise<string[]>;
  /** Checker verdicts on the videos' takeaways (active checker version). */
  verdicts(videoIds: string[]): Promise<VerdictRow[]>;
  generation(readerId: string): Promise<string | null>;
  insert(row: RecapRow): Promise<boolean>;
}

export interface RecapStats { enabled: boolean; readers: number; due: number; written: number; skipped: number; failed: number }

/** How far back a video that missed an earlier recap can still be included. */
const LATE_WINDOW_MS = 48 * 3_600_000;

interface FollowedChannel { channelId: string; sourceId: string; sourceName: string }
type Source = { id?: unknown; url?: unknown; name?: unknown; platform?: unknown; youtubeChannelId?: unknown };

export function readerSettings(value: unknown): RecapSettings | null {
  if (!value || typeof value !== 'object') return null;
  const s = value as Record<string, unknown>;
  if (!validTimezone(s.timezone) || !validDeliveryTime(s.deliveryTime)) return null;
  const text = (v: unknown, fallback: string) => typeof v === 'string' && /^[a-z]{2}(?:-[A-Za-z]{2})?$/.test(v) ? v : fallback;
  return {
    timezone: s.timezone, deliveryTime: s.deliveryTime,
    recapLanguage: text(s.recapLanguage, 'en'), interfaceLanguage: text(s.interfaceLanguage, 'en'),
    interests: Array.isArray(s.interests) ? s.interests.filter((i): i is string => typeof i === 'string' && i.length <= 80).slice(0, 20) : [],
  };
}

/** The reader's followed sources, and which of them are YouTube channels the pipeline collects. */
export function followedSources(reader: ReaderRow, pipelineChannels: Map<string, ChannelRow>): { all: Source[]; channels: FollowedChannel[] } {
  const followed = new Set(Array.isArray(reader.followed) ? reader.followed.filter((id): id is string => typeof id === 'string') : []);
  const all = (Array.isArray(reader.sources) ? reader.sources as Source[] : []).filter(source => source && typeof source.id === 'string' && followed.has(source.id));
  const channels: FollowedChannel[] = [];
  for (const source of all) {
    const channelId = sourceChannel(source);
    if (!channelId || !pipelineChannels.has(channelId) || channels.some(c => c.channelId === channelId)) continue;
    channels.push({ channelId, sourceId: source.id as string, sourceName: typeof source.name === 'string' ? source.name.slice(0, 200) : pipelineChannels.get(channelId)?.title ?? String(source.platform) });
  }
  return { all, channels };
}

export function coverage(all: Source[], pipelineChannels: Map<string, ChannelRow>): SourceCoverage[] {
  return all.map(source => {
    const channel = pipelineChannels.get(sourceChannel(source) ?? '');
    const base = { sourceId: String(source.id), sourceName: typeof source.name === 'string' ? source.name.slice(0, 200) : 'Source', platform: typeof source.platform === 'string' ? source.platform : 'Unknown' };
    if (channel) return { ...base, state: channel.last_check_status === 'error' ? 'failed' : channel.last_check_status === 'partial' ? 'partial' : channel.last_checked_at ? 'checked' : 'unknown', checkedAt: channel.last_checked_at, reason: null };
    return { ...base, state: 'blocked', checkedAt: null, reason: 'provider_channel_outside_scope' };
  });
}

/** A stable UUID-shaped value for readers without a saved recap schedule. */
async function derivedGeneration(readerId: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('therecap:recap-v2:' + readerId))).slice(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x50; bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Done when the checker has judged the video's takeaways and no borderline item waits for the owner. */
export function checkState(verdicts: VerdictRow[]): 'pending' | 'done' {
  return verdicts.length && !verdicts.some(v => v.verdict === 'borderline' && !v.owner_decision) ? 'done' : 'pending';
}

export async function buildVideos(store: RecapStore, readerId: string, channels: FollowedChannel[], cycle: Cycle): Promise<RecapVideo[]> {
  const byChannel = new Map(channels.map(c => [c.channelId, c]));
  const after = new Date(Date.parse(cycle.periodStart) - LATE_WINDOW_MS).toISOString();
  // Shorts get no takeaways, so they never appear in a recap.
  const rows = (await store.videos([...byChannel.keys()], after, cycle.cutoffAt)).filter(video => video.is_short !== true);
  if (!rows.length) return [];
  const ids = rows.map(video => video.video_id);
  const posts = ids.filter(id => SOCIAL_POST_ID.test(id));
  const [takeaways, keywords, transcripts, verdicts, includedUrls, noDrafts] = await Promise.all([
    store.takeaways(ids), store.keywords(ids), store.transcripts(ids), store.verdicts(ids), store.includedUrls(readerId, cycle.localDate),
    posts.length ? store.postsWithoutDrafts(posts) : [],
  ]);
  const empty = new Set(noDrafts);
  const alreadyIncluded = (row: VideoRow) => includedUrls.some(url => url === row.url || (!SOCIAL_POST_ID.test(row.video_id) && url.includes(row.video_id)));
  const videos: RecapVideo[] = [];
  for (const row of rows) {
    const transcript = transcripts.find(t => t.video_id === row.video_id);
    if (transcript?.status === 'short') continue;
    const instagram = INSTAGRAM_POST_ID.test(row.video_id);
    const usable = transcript?.status === 'ready' && (!instagram || transcript.instagram_evidence);
    const missing = (instagram && row.instagram_complete !== true) || !!transcript && ['no_captions', 'unavailable', 'failed'].includes(transcript.status);
    const own = takeaways.filter(t => t.video_id === row.video_id);
    // Skipped (no transcript after its attempts): listed only as a count, outside the recap's coverage.
    const skipped = !own.length && !!transcript && transcriptSkipped(transcript);
    const inPeriod = Date.parse(row.published_at) > Date.parse(cycle.periodStart);
    // Earlier videos join only when they missed earlier recaps and are ready now.
    if (!inPeriod && (!own.length || alreadyIncluded(row))) continue;
    const channel = byChannel.get(row.channel_id)!;
    videos.push({
      videoId: row.video_id, sourceId: channel.sourceId, sourceName: channel.sourceName, title: row.title,
      url: row.url, publishedAt: new Date(row.published_at).toISOString(), late: !inPeriod,
      content: usable ? 'ready' : skipped ? 'skipped' : missing ? 'missing' : 'pending',
      textSha256: transcript?.text_sha256 ?? null,
      checked: empty.has(row.video_id) ? 'done' : checkState(verdicts.filter(v => v.video_id === row.video_id)),
      takeaways: own.map(t => ({ id: Number(t.id), version: t.version, position: t.position, text: t.text, quote: t.quote, startSeconds: t.start_seconds === null ? null : Number(t.start_seconds) })),
      keywords: keywords.filter(k => k.video_id === row.video_id).sort((a, b) => Number(b.relevance ?? 0) - Number(a.relevance ?? 0)).map(k => k.name),
    });
  }
  return videos;
}

export async function runRecap(deps: { store: RecapStore; now: () => Date }): Promise<RecapStats> {
  const { store } = deps;
  const stats: RecapStats = { enabled: false, readers: 0, due: 0, written: 0, skipped: 0, failed: 0 };
  const service = await store.service();
  if (!service.enabled) { log('recap', 'disabled'); return stats; }
  stats.enabled = true;
  const [readers, channelRows] = await Promise.all([store.readers(), store.channels()]);
  const pipelineChannels = new Map(channelRows.map(c => [c.channel_id, c]));
  stats.readers = readers.length;
  for (const reader of readers) {
    try {
      const settings = readerSettings(reader.settings);
      const { all, channels } = followedSources(reader, pipelineChannels);
      // Nothing to recap until the reader follows a channel the pipeline collects.
      if (!settings || !channels.length) { stats.skipped++; continue; }
      const now = deps.now().getTime();
      const cycle = dueCycle(now, settings.timezone, settings.deliveryTime);
      if (await store.hasRecap(reader.user_id, cycle.localDate)) { stats.skipped++; continue; }
      stats.due++;
      const videos = await buildVideos(store, reader.user_id, channels, cycle);
      const { status, snapshot } = composeRecap({ settings, cycle, videos, sources: coverage(all, pipelineChannels) });
      const written = await store.insert({
        reader_id: reader.user_id, local_date: cycle.localDate, period_start: cycle.periodStart, cutoff_at: cycle.cutoffAt,
        status, snapshot, workspace_revision: reader.updated_at,
        generation: (await store.generation(reader.user_id)) ?? await derivedGeneration(reader.user_id),
        published_at: status === 'awaiting_review' ? null : deps.now().toISOString(),
      });
      if (written) { stats.written++; log('recap', 'written', { localDate: cycle.localDate, status, videos: videos.length, topics: snapshot.topics.length }); }
      else stats.skipped++;
    } catch (error) {
      stats.failed++;
      log('recap', 'reader_failed', { error: errorMessage(error) });
    }
  }
  log('recap', 'run', { ...stats });
  return stats;
}

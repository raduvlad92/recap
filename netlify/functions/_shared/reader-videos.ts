/** Reader cards from Pipeline v2: the videos of the YouTube channels a reader
 * follows, with only the takeaways and keywords the checker published.
 * Pipeline tables are service-role only; this handler returns a reader's own subset. */
import type { PipelineReaderPage, PipelineReaderVideo, PipelineTranscript } from '../../../src/lib/pipeline-reader-types';
import { database } from './admin-data';
import { authenticate, CollectionError, errorResponse, json, runtimeEnv, type Env } from './security';

type DB = ReturnType<typeof database>;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const CHANNEL_URL = /^https:\/\/(?:www\.|m\.)?youtube\.com\/channel\/(UC[A-Za-z0-9_-]{22})(?:[/?#]|$)/;
const MAX_VIDEOS = 150;
const fail = (code: string, status = 502, message = 'Video takeaways are unavailable right now.'): never => { throw new CollectionError(status, code, message); };

export function channelIdFromUrl(url: unknown): string | null {
  return typeof url === 'string' ? CHANNEL_URL.exec(url.trim())?.[1] ?? null : null;
}

/** Followed YouTube sources by channel ID (the first followed source wins). */
export function followedChannels(sources: unknown, followed: unknown): Map<string, string> {
  const ids = new Set(Array.isArray(followed) ? followed.filter((id): id is string => typeof id === 'string') : []);
  const result = new Map<string, string>();
  for (const source of Array.isArray(sources) ? sources : []) {
    if (!source || typeof source !== 'object') continue;
    const { id, platform, url, youtubeChannelId } = source as Record<string, unknown>;
    // A pasted handle link (/@name) carries the channel ID the website resolved for it.
    const resolved = typeof youtubeChannelId === 'string' && /^UC[A-Za-z0-9_-]{22}$/.test(youtubeChannelId) ? youtubeChannelId : null;
    const channel = platform === 'YouTube' && typeof id === 'string' && ids.has(id) ? channelIdFromUrl(url) ?? resolved : null;
    if (channel && !result.has(channel)) result.set(channel, id as string);
  }
  return result;
}

export function formatDuration(seconds: unknown): string | undefined {
  const value = Number(seconds);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  const s = Math.floor(value), pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
}

async function rows<T>(query: PromiseLike<{ data: T[] | null; error: unknown }>): Promise<T[]> {
  const { data, error } = await query;
  if (error) fail('pipeline_read_failed');
  return data ?? [];
}

type VideoRow = { video_id: string; channel_id: string; title: string; url: string; published_at: string; is_short: boolean | null };
type TakeawayRow = { video_id: string; position: number; text: string; quote: string; start_seconds: number | string | null };
type KeywordRow = { video_id: string; name: string; kind: string; relevance: number | string | null };
type TranscriptRow = { video_id: string; status: string; duration_seconds: number | null };
type VerdictRow = { video_id: string; item_type: string; verdict: string; owner_decision: string | null };

export async function readerVideos(db: DB, channels: Map<string, string>): Promise<PipelineReaderVideo[]> {
  const covered = (await rows<{ channel_id: string }>(db.from('pipeline_channels').select('channel_id').eq('enabled', true).in('channel_id', [...channels.keys()])))
    .map(row => row.channel_id);
  if (!covered.length) return [];
  const videos = await rows<VideoRow>(db.from('pipeline_videos').select('video_id,channel_id,title,url,published_at,is_short')
    .in('channel_id', covered).order('published_at', { ascending: false }).limit(MAX_VIDEOS));
  if (!videos.length) return [];
  const ids = videos.map(video => video.video_id);
  const [takeaways, keywords, transcripts, verdicts] = await Promise.all([
    rows<TakeawayRow>(db.from('pipeline_published_takeaways').select('video_id,position,text,quote,start_seconds').in('video_id', ids).order('position')),
    rows<KeywordRow>(db.from('pipeline_published_keywords').select('video_id,name,kind,relevance').in('video_id', ids)),
    rows<TranscriptRow>(db.from('pipeline_transcripts').select('video_id,status,duration_seconds').in('video_id', ids)),
    rows<VerdictRow>(db.from('pipeline_verdicts').select('video_id,item_type,verdict,owner_decision').in('video_id', ids)),
  ]);
  return videos.map(video => {
    const transcript = transcripts.find(row => row.video_id === video.video_id);
    const own = <T extends { video_id: string }>(list: T[]) => list.filter(row => row.video_id === video.video_id);
    const checked = (kind: string) => own(verdicts).filter(row => row.item_type === kind);
    // Analysis status for items not (yet) published: still running, waiting for the owner, or nothing passed.
    const analysis = (kind: string, published: number): PipelineReaderVideo['takeawayState'] =>
      published ? 'ready' : transcript?.status !== 'ready' ? 'waiting'
        : !checked(kind).length ? 'running'
          : checked(kind).some(row => row.verdict === 'borderline' && !row.owner_decision) ? 'review' : 'empty';
    const videoTakeaways = own(takeaways).map(row => ({ text: row.text, quote: row.quote, startSeconds: row.start_seconds === null ? null : Number(row.start_seconds) }));
    const videoKeywords = own(keywords).sort((a, b) => Number(b.relevance ?? 0) - Number(a.relevance ?? 0)).map(row => ({ name: row.name, kind: row.kind }));
    const short = video.is_short === true || transcript?.status === 'short';
    return {
      videoId: video.video_id, channelId: video.channel_id, sourceId: channels.get(video.channel_id)!,
      title: video.title, url: video.url, publishedAt: new Date(video.published_at).toISOString(), isShort: short,
      duration: formatDuration(transcript?.duration_seconds),
      transcript: transcript?.status === 'ready' ? 'ready' : short ? 'short' : !transcript || transcript.status === 'requested' ? 'pending' : 'missing',
      takeawayState: short ? 'empty' : analysis('takeaway', videoTakeaways.length),
      keywordState: short ? 'empty' : analysis('keyword', videoKeywords.length),
      takeaways: videoTakeaways, keywords: videoKeywords,
    } satisfies PipelineReaderVideo;
  });
}

async function readerTranscript(db: DB, channels: Map<string, string>, videoId: string): Promise<PipelineTranscript> {
  const video = (await rows<{ channel_id: string }>(db.from('pipeline_videos').select('channel_id').eq('video_id', videoId).limit(1)))[0];
  if (!video || !channels.has(video.channel_id)) return fail('transcript_not_found', 404, 'This transcript is unavailable.');
  const row = (await rows<{ status: string; segments: unknown }>(db.from('pipeline_transcripts').select('status,segments').eq('video_id', videoId).limit(1)))[0];
  if (row?.status !== 'ready' || !Array.isArray(row.segments)) return fail('transcript_not_found', 404, 'This transcript is unavailable.');
  return { videoId, segments: row.segments.flatMap(segment => segment && typeof segment.text === 'string' && Number.isFinite(segment.start)
    ? [{ start: Number(segment.start), text: segment.text }] : []) };
}

export function createReaderVideosHandler(overrides: Partial<{ env: Env; db: () => DB; verify: typeof authenticate }> = {}) {
  const env = overrides.env || runtimeEnv, verify = overrides.verify || authenticate;
  return async (request: Request): Promise<Response> => {
    try {
      if (request.method !== 'GET') return json({ error: { code: 'method_not_allowed', message: 'Use GET.' } }, 405);
      const readerId = await verify(request, env), db = overrides.db ? overrides.db() : database(env);
      const service = await db.from('pipeline_services').select('enabled').eq('name', 'recap').maybeSingle();
      if (service.error) fail('pipeline_read_failed');
      // The `recap` switch decides whether readers see Pipeline v2 results.
      if (!service.data?.enabled) return json({ enabled: false, videos: [] } satisfies PipelineReaderPage);
      const workspace = await db.from('reader_workspaces').select('sources:state->customSources,followed:state->followedSourceIds').eq('user_id', readerId).maybeSingle();
      if (workspace.error) fail('workspace_read_failed');
      const channels = followedChannels(workspace.data?.sources, workspace.data?.followed);
      const transcript = new URL(request.url).searchParams.get('transcript');
      if (transcript !== null) {
        if (!VIDEO_ID.test(transcript)) fail('invalid_video_id', 400, 'Choose a valid video.');
        return json(await readerTranscript(db, channels, transcript));
      }
      return json({ enabled: true, videos: channels.size ? await readerVideos(db, channels) : [] } satisfies PipelineReaderPage);
    } catch (error) { return errorResponse(error); }
  };
}

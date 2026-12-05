import { createHash } from 'node:crypto';
import { isSegmentArray, joinedText } from '../../../pipeline/shared/segments';
import type { SourceUpdate } from '../../../src/lib/types';
import { database } from './admin-data';
import { authenticate, CollectionError, errorResponse, json, runtimeEnv, type Env } from './security';

interface PublishedVideo {
  videoId: string;
  updateId: string;
  sourceId: string;
  title: string;
  url: string;
  publishedAt: string;
  short: boolean | null;
  segments: unknown;
  takeaways: Array<{ text: string; startSeconds: number | null }>;
  keywords: string[];
}

const pageSize = 12;
const videoIdPattern = /^[A-Za-z0-9_-]{11}$/;

function readerCard(video: PublishedVideo): SourceUpdate {
  const segments = video.segments;
  const hasTranscript = video.short === false && isSegmentArray(segments);
  const content = hasTranscript ? joinedText(segments) : undefined;
  const hash = content ? createHash('sha256').update(content).digest('hex') : undefined;
  const starts = new Set(hasTranscript ? segments.map(segment => segment.start) : []);
  const videoHighlights = hasTranscript ? video.takeaways.map(point => ({ text: point.text,
    ...(point.startSeconds !== null && starts.has(point.startSeconds) ? { startSeconds: point.startSeconds } : {}),
  })) : [];
  const keywords = hasTranscript ? video.keywords : [];
  return {
    id: video.updateId, sourceId: video.sourceId, title: video.title, url: video.url,
    publishedAt: new Date(video.publishedAt).toISOString(), format: 'video', isSample: false,
    contributorIds: [], summary: '', topics: keywords, brands: [], sponsors: [], references: [], insights: [],
    videoFormat: { kind: video.short === null ? 'unknown' : video.short ? 'short' : 'regular', basis: 'provider' },
    contentKind: hasTranscript ? 'transcript' : 'metadata_only',
    ...(hasTranscript && { content, transcriptSegments: segments.map(({ start, text }) => ({ startSeconds: start, text })) }),
    videoHighlights,
    ...(hash && videoHighlights.length > 0 && { videoSummary: { ruleVersion: 'takeaways-v1', status: 'ready', captionHash: hash, timingBasis: 'captions' } }),
    videoKeywords: keywords.map(label => ({ label, ranges: [] })), keywordContentHash: hash ?? null,
  };
}

interface PublishedPage { enabled: boolean; videos: PublishedVideo[] }

async function readPublishedPage(readerId: string, before: string | null, afterId: string | null, env: Env): Promise<PublishedPage> {
  const { data, error } = await database(env).rpc('pipeline_reader_cards', { p_reader_id: readerId, p_before: before, p_after_id: afterId })
    .abortSignal(AbortSignal.timeout(12_000));
  // A website deploy can precede migration 0002. Its absence is the default-off case.
  if (error?.code === 'PGRST202') return { enabled: false, videos: [] };
  if (error) throw new CollectionError(503, 'pipeline_cards_unavailable', 'Published videos could not be loaded.');
  return data as PublishedPage;
}

export function createPipelineReaderCardsHandler(overrides: Partial<{ env: Env; readPage: typeof readPublishedPage; verify: typeof authenticate }> = {}) {
  const env = overrides.env ?? runtimeEnv;
  return async (request: Request): Promise<Response> => {
    try {
      if (request.method !== 'GET') return json({ error: { code: 'method_not_allowed', message: 'Use GET.' } }, 405);
      const readerId = await (overrides.verify ?? authenticate)(request, env);
      const { searchParams } = new URL(request.url);
      const before = searchParams.get('before');
      const afterId = searchParams.get('afterId');
      if ((before === null) !== (afterId === null) || (before !== null && !Number.isFinite(Date.parse(before))) || (afterId !== null && !videoIdPattern.test(afterId))) {
        throw new CollectionError(400, 'invalid_pipeline_cursor', 'The video page cursor is invalid.');
      }
      const page = await (overrides.readPage ?? readPublishedPage)(readerId, before, afterId, env);
      if (!page.enabled) return json({ enabled: false, updates: [], next: null });
      const last = page.videos.length === pageSize ? page.videos.at(-1) : undefined;
      return json({ enabled: true, updates: page.videos.map(readerCard),
        next: last ? { before: last.publishedAt, afterId: last.videoId } : null });
    } catch (error) { return errorResponse(error); }
  };
}

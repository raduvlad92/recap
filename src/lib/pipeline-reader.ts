import { useCallback, useEffect, useRef, useState } from 'react';
import { useRecapAuth } from './auth';
import type { PipelineReaderPage, PipelineReaderVideo, PipelineTranscript } from './pipeline-reader-types';
import { socialPost } from '../../pipeline/shared/source-ids';
import type { SourceUpdate } from './types';

const youtubeId = (url: string): string | undefined => /[?&]v=([A-Za-z0-9_-]{11})(?:&|$)/.exec(url)?.[1] ?? /youtube\.com\/(?:shorts|live)\/([A-Za-z0-9_-]{11})/.exec(url)?.[1];

/** The card for one Pipeline v2 video. An archived card for the same video keeps
 * its identity (saved and read-later marks) but shows the v2 results instead. */
export function pipelineUpdate(video: PipelineReaderVideo, archived?: SourceUpdate): SourceUpdate {
  const pipeline = {
    version: 'v2' as const, instagramKind: video.instagramKind, transcript: video.transcript, takeawayState: video.takeawayState, keywordState: video.keywordState,
    takeaways: video.takeaways, keywords: video.keywords,
    ...(video.guideStatus ? { guide: { videoId: video.videoId, status: video.guideStatus } } : {}),
  };
  const post = video.postText || video.instagramKind ? {
    summary: '', content: video.postText, contentKind: video.postText ? 'feed_text' as const : 'metadata_only' as const, format: 'post' as const,
    ...(video.instagramKind ? { media: video.media, image: video.media?.[0]?.previewUrl, coverage: undefined } : {}),
  } : null;
  if (archived) return { ...archived, title: video.title || archived.title, ...post, pipeline };
  if (post) return {
    id: 'v2-' + video.videoId, sourceId: video.sourceId, contributorIds: [], title: video.title, url: video.url,
    publishedAt: video.publishedAt, topics: [], brands: [], sponsors: [], references: [], insights: [], isSample: false,
    ...post, pipeline,
  };
  return {
    id: 'v2-' + video.videoId, sourceId: video.sourceId, contributorIds: [], title: video.title, summary: '', url: video.url,
    publishedAt: video.publishedAt, format: 'video', topics: [], brands: [], sponsors: [], references: [], insights: [], isSample: false,
    image: `https://i.ytimg.com/vi/${video.videoId}/hqdefault.jpg`, ...(video.duration ? { duration: video.duration } : {}),
    isShort: video.isShort, videoFormat: { kind: video.isShort ? 'short' : 'regular', basis: 'provider' }, pipeline,
  };
}

/** Adds Pipeline v2 videos to the feed, replacing archived cards of the same video. */
export function mergePipelineVideos(updates: SourceUpdate[], videos: PipelineReaderVideo[] | undefined): SourceUpdate[] {
  if (!videos?.length) return updates;
  const byKey = new Map(videos.map(video => [video.sourceId + '\n' + video.videoId, video]));
  const used = new Set<PipelineReaderVideo>();
  const merged = updates.map(update => {
    const id = socialPost('instagram', update.url)?.id ?? socialPost('linkedin', update.url)?.id
      ?? (update.format === 'video' ? youtubeId(update.url) : undefined);
    const video = id ? byKey.get(update.sourceId + '\n' + id) : undefined;
    if (!video || used.has(video)) return update;
    used.add(video);
    return pipelineUpdate(video, update);
  });
  for (const video of videos) if (!used.has(video)) merged.push(pipelineUpdate(video));
  return merged;
}

/** Loads the reader's Pipeline v2 cards; refreshes every few minutes while the page is visible. */
export function usePipelineVideos(followKey: string): PipelineReaderVideo[] | undefined {
  const auth = useRecapAuth();
  const [page, setPage] = useState<{ owner: string; videos: PipelineReaderVideo[] }>();
  const owner = auth.isSignedIn ? auth.userId ?? '' : '';
  const getToken = useRef(auth.getToken); getToken.current = auth.getToken;
  const load = useCallback(async (signal: AbortSignal) => {
    const token = await getToken.current();
    if (!token || signal.aborted) return;
    const response = await fetch('/api/reader-videos', { headers: { authorization: 'Bearer ' + token }, cache: 'no-store', signal });
    if (!response.ok) return; // The archive remains visible when v2 is unavailable.
    const data = await response.json() as PipelineReaderPage;
    if (!signal.aborted && Array.isArray(data.videos)) setPage({ owner, videos: data.enabled ? data.videos : [] });
  }, [owner]);
  useEffect(() => {
    if (!owner) { setPage(undefined); return; }
    const abort = new AbortController();
    void load(abort.signal).catch(() => {});
    const timer = window.setInterval(() => { if (document.visibilityState === 'visible') void load(abort.signal).catch(() => {}); }, 180_000);
    return () => { abort.abort(); window.clearInterval(timer); };
  }, [owner, followKey, load]);
  return page?.owner === owner ? page.videos : undefined;
}

export function usePipelineTranscript(update: SourceUpdate): { text: string; loading: boolean; failed: boolean } {
  const auth = useRecapAuth();
  const videoId = update.pipeline?.transcript === 'ready'
    ? update.pipeline.instagramKind ? socialPost('instagram', update.url)?.id : !update.content ? youtubeId(update.url) : undefined
    : undefined;
  const [state, setState] = useState<{ id?: string; text: string; failed: boolean }>({ text: '', failed: false });
  useEffect(() => {
    if (!videoId) return;
    const abort = new AbortController();
    setState({ id: videoId, text: '', failed: false });
    void (async () => {
      const token = await auth.getToken();
      const response = await fetch('/api/reader-videos?transcript=' + encodeURIComponent(videoId), { headers: { authorization: 'Bearer ' + token }, cache: 'no-store', signal: abort.signal });
      if (!response.ok) throw new Error('transcript');
      const data = await response.json() as PipelineTranscript;
      if (!abort.signal.aborted) setState({ id: videoId, text: data.segments.map(segment => segment.text).join('\n'), failed: false });
    })().catch(() => { if (!abort.signal.aborted) setState({ id: videoId, text: '', failed: true }); });
    return () => abort.abort();
  }, [videoId]);
  return { text: state.id === videoId ? state.text : '', loading: !!videoId && state.id === videoId && !state.text && !state.failed || !!videoId && state.id !== videoId, failed: state.id === videoId && state.failed };
}

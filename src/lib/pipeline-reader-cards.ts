import type { SourceUpdate } from './types';
import { youtubeVideoId } from './video-format';

export async function readPipelineReaderCards(token: string, signal: AbortSignal): Promise<SourceUpdate[]> {
  const updates: SourceUpdate[] = [];
  let query = new URLSearchParams();
  for (;;) {
    const response = await fetch('/api/pipeline-reader-cards?' + query, {
      headers: { authorization: 'Bearer ' + token }, cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    });
    if (!response.ok) throw new Error('Published videos could not be loaded.');
    const page = await response.json() as { enabled: boolean; updates: SourceUpdate[]; next: { before: string; afterId: string } | null };
    if (!page.enabled) return [];
    updates.push(...page.updates);
    if (!page.next) return updates;
    const next = new URLSearchParams(page.next);
    if (next.toString() === query.toString()) throw new Error('The published video page did not advance.');
    query = next;
  }
}

export function mergePipelineReaderCards(archived: SourceUpdate[], published: SourceUpdate[], followedSourceIds: string[]): SourceUpdate[] {
  if (!published.length) return archived;
  const followed = new Set(followedSourceIds);
  const videoKey = (update: SourceUpdate) => {
    const videoId = update.format === 'video' && !update.isSample ? youtubeVideoId(update.url) : undefined;
    return videoId && JSON.stringify([update.sourceId, videoId]);
  };
  const byVideo = new Map<string, SourceUpdate>();
  for (const update of published) {
    const key = videoKey(update);
    if (key && followed.has(update.sourceId)) byVideo.set(key, update);
  }
  const matched = new Set<string>();
  const updates = archived.map(update => {
    const key = videoKey(update);
    const current = key && byVideo.get(key);
    if (!key || !current) return update;
    matched.add(key);
    // Preserve bookmarks and original attribution when the same video already has an archive row.
    return { ...current, id: update.id, contributorIds: update.contributorIds,
      references: update.references, image: update.image, duration: update.duration };
  });
  for (const [key, update] of byVideo) if (!matched.has(key)) updates.push(update);
  return updates.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}

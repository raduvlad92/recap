import { eq, inList, type Db } from '../../../shared/db';
import { estimateInstagramMedia, type MediaExtractor } from '../../../shared/instagram-extraction';
import { MAX_INSTAGRAM_ASSETS, type InstagramAsset, type InstagramMedia } from '../../../shared/instagram-media';
import { log, nextMonthStartIso } from '../../../shared/log';
import { joinedText, sha256Hex } from '../../../shared/segments';
import type { ServiceRow } from '../../../shared/service';
import type { Segment } from '../../../shared/types';
import { retryAt, type TranscriptsStore } from './transcripts';

interface PostRow { video_id: string; instagram_media: InstagramMedia }

/** A credit pause from the extractor: its own time if it is in the next 32 days, else next month. */
export function pauseUntil(value: string | undefined, now: Date): string {
  const at = Date.parse(value ?? '');
  return at > now.getTime() && at - now.getTime() <= 32 * 86_400_000 ? new Date(at).toISOString() : nextMonthStartIso(now);
}

/** Inline limits apply to one request. Keep photos in order and send each video whole. */
export function groupInstagramMedia(assets: InstagramAsset[]): InstagramAsset[][] {
  const groups: InstagramAsset[][] = [];
  for (const asset of assets) {
    const group = groups.at(-1);
    if (asset.type === 'image' && group?.[0]?.type === 'image' && group.length < 4) group.push(asset);
    else groups.push([asset]);
  }
  return groups;
}

export async function prepareInstagram(db: Db, store: TranscriptsStore, extractor: MediaExtractor, ids: string[], service: ServiceRow, now: Date): Promise<string[]> {
  if (!ids.length) return [];
  const posts = await db.select<PostRow>('pipeline_videos',
    `select=video_id,instagram_media&${inList('video_id', ids)}&instagram_media->>complete=eq.true`);
  if (!posts.length) return [];
  const states = await db.select<{ video_id: string; attempts: number; status: string; instagram_evidence: boolean; next_attempt_at: string | null }>('pipeline_transcripts',
    `select=video_id,attempts,status,instagram_evidence,next_attempt_at&${inList('video_id', posts.map(row => row.video_id))}`);
  const due = posts.filter(post => {
    const state = states.find(row => row.video_id === post.video_id);
    return !state || state.status === 'ready' && !state.instagram_evidence || !!state.next_attempt_at && Date.parse(state.next_attempt_at) <= now.getTime();
  }).slice(0, 3);
  const ready: string[] = [];
  for (const post of due) {
    const videoId = post.video_id;
    if (!(await store.claim([videoId], now)).length) continue;
    const attempts = (states.find(row => row.video_id === videoId)?.attempts ?? 0) + 1;
    const assets = post.instagram_media.assets;
    const groups = groupInstagramMedia(assets).map(group => ({ assets: group, estimate: estimateInstagramMedia(group) }));
    const estimate = groups.reduce((usd, group) => usd + group.estimate, 0);
    const updated_at = now.toISOString();
    const save = async (patch: Record<string, unknown>) => {
      const filters = `${eq('video_id', videoId)}&status=eq.requested&${eq('requested_at', updated_at)}`;
      return db.update<{ video_id: string }>('pipeline_transcripts', filters, { ...patch, updated_at });
    };
    if (!assets.length || assets.length > MAX_INSTAGRAM_ASSETS) {
      await save({ status: 'failed', error: 'Instagram attachment inventory is incomplete', next_attempt_at: null });
      continue;
    }
    if (!(await store.budget(service, estimate)).allowed) {
      await save({ status: 'failed', error: 'Monthly media budget reached', next_attempt_at: nextMonthStartIso(now) });
      continue;
    }
    const segments: Segment[] = [];
    let offset = 0;
    for (const group of groups) {
      const result = await extractor.extract(group.assets, offset, assets.length, true)
        .catch(() => ({ ok: false, reason: 'Media extractor is unavailable', charges: [] } as const));
      const charges = result.charges ?? ('ref' in result && result.ref ? [{ ref: result.ref, cost: result.cost ?? null }] : []);
      for (const { ref, cost } of charges) await store.recordSpend({
        service: 'transcripts', provider: 'openrouter', ref, usd: cost ?? group.estimate / charges.length, estimated: cost == null,
      });
      if (!result.ok) {
        const stop = 'budgetStop' in result && result.budgetStop;
        await save({ status: 'failed', error: result.reason.slice(0, 500), next_attempt_at: stop ? pauseUntil(result.pausedUntil, now) : retryAt(attempts, now) });
        log('transcripts', 'instagram_media_failed', { videoId, reason: result.reason });
        break;
      }
      for (const segment of result.segments) segments.push({ ...segment, i: segments.length + 1 });
      offset += group.assets.length;
    }
    if (offset !== assets.length || !segments.length) continue;
    const text = joinedText(segments);
    const duration = post.instagram_media.kind === 'video' ? assets[0]?.durationSeconds : undefined;
    const saved = await save({
      status: 'ready', instagram_evidence: true, segments, segment_count: segments.length, char_count: text.length,
      duration_seconds: duration ? Math.ceil(duration) : null, text_sha256: await sha256Hex(text), ready_at: updated_at, error: null,
    });
    if (saved.length) ready.push(videoId);
  }
  return ready;
}

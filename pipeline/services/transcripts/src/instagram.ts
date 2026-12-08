import { eq, inList, type Db } from '../../../shared/db';
import type { MediaExtractor } from '../../../shared/instagram-extraction';
import type { InstagramMedia } from '../../../shared/instagram-media';
import { backoffMs, log, nextMonthStartIso } from '../../../shared/log';
import { joinedText, sha256Hex } from '../../../shared/segments';
import type { ServiceRow } from '../../../shared/service';
import type { TranscriptsStore } from './transcripts';

interface PostRow { video_id: string; instagram_media: InstagramMedia }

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
    // Provider's listed rates, with room for unknown video duration and maximum output.
    const estimate = 0.006 + assets.reduce((usd, asset) => usd + (asset.type === 'video'
      ? Math.max(asset.durationSeconds ?? 180, 30) * 0.00006 : 0.0004), 0);
    const updated_at = now.toISOString();
    const save = async (patch: Record<string, unknown>) => {
      const filters = `${eq('video_id', videoId)}&status=eq.requested&${eq('requested_at', updated_at)}`;
      return db.update<{ video_id: string }>('pipeline_transcripts', filters, { ...patch, updated_at });
    };
    const spend = (ref: string, cost: number | null) => store.recordSpend({
      service: 'transcripts', provider: 'openrouter', ref, usd: cost ?? estimate, estimated: cost === null,
    });
    if (!(await store.budget(service, estimate)).allowed) {
      await save({ status: 'failed', error: 'Monthly media budget reached', next_attempt_at: nextMonthStartIso(now) });
      continue;
    }
    const result = await extractor.extract(assets).catch(() => ({ ok: false, reason: 'Media extractor is unavailable' } as const));
    if ('ref' in result && result.ref) await spend(result.ref, result.cost ?? null);
    if (!result.ok) {
      await save({ status: 'failed', error: result.reason, next_attempt_at: 'budgetStop' in result && result.budgetStop ? nextMonthStartIso(now)
        : attempts < 4 ? new Date(now.getTime() + backoffMs(attempts)).toISOString() : null });
      log('transcripts', 'instagram_media_failed', { videoId, reason: result.reason });
      continue;
    }
    const { segments } = result;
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

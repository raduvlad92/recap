import { skipReason, transcriptSkipped } from '../../../pipeline/shared/transcript-skip';
import type { PipelineReview, PipelineReviewDecision, PipelineReviewIdentity, PipelineSkippedItem } from '../../../src/lib/pipeline-review-types';
import { database } from './admin-data';
import { reviewExpiry } from './pipeline-review-expiry';
import { CollectionError } from './security';

type Database = ReturnType<typeof database>;
const pageSize = 20;
const SKIPPED_DAYS = 30;

/** Items skipped with no transcript in the last 30 days, newest first, with the reason. */
export async function skippedTranscripts(db: Database, now = Date.now()): Promise<PipelineSkippedItem[]> {
  const { data, error } = await db.from('pipeline_transcripts')
    .select('video_id,status,attempts,error,next_attempt_at,updated_at,pipeline_videos(title,url)')
    .in('status', ['failed', 'no_captions', 'unavailable'])
    .gte('updated_at', new Date(now - SKIPPED_DAYS * 86_400_000).toISOString())
    .order('updated_at', { ascending: false }).limit(200)
    .overrideTypes<Array<{ video_id: string; status: string; attempts: number; error: string | null; next_attempt_at: string | null;
      updated_at: string; pipeline_videos: { title: string; url: string } | null }>, { merge: false }>();
  if (error || !data) throw new Error('skipped transcripts read failed');
  return data.filter(row => transcriptSkipped(row)).slice(0, 50).map(row => ({
    video_id: row.video_id, title: row.pipeline_videos?.title ?? row.video_id, url: row.pipeline_videos?.url ?? '',
    reason: skipReason(row), attempts: row.attempts, retry_at: row.next_attempt_at, updated_at: row.updated_at,
  }));
}

export async function listPipelineReviews(db: Database, page: number, now = Date.now()) {
  // The expiry summary and the skipped list are informational: if they cannot be read, the queue still loads.
  const [{ data, count, error }, pipelineExpiry, pipelineSkipped] = await Promise.all([
    db.from('pipeline_owner_review_queue')
      .select('item_type,item_id,checker_version,revision,item,video_title,video_url,confidence,segment_ids,cited_segments,reasons', { count: 'exact' })
      .order('created_at').order('item_type').order('item_id')
      .range(page * pageSize, (page + 1) * pageSize - 1)
      .overrideTypes<PipelineReview[], { merge: false }>(),
    reviewExpiry(db, now).catch(() => null),
    skippedTranscripts(db, now).catch(() => null),
  ]);
  if (error || !data || count === null) {
    throw new CollectionError(502, 'pipeline_review_read_failed', 'The pipeline review queue could not be read. Try again.');
  }
  return { pipelineReviews: data, total: count, page, pageSize, pipelineExpiry, pipelineSkipped };
}

export async function decidePipelineReview(db: Database, body: Record<string, unknown>) {
  const { item_type, item_id, checker_version, revision, decision } = body;
  if ((item_type !== 'takeaway' && item_type !== 'keyword') ||
      typeof item_id !== 'string' || !/^[1-9]\d{0,18}$/.test(item_id) || BigInt(item_id) > 9223372036854775807n ||
      typeof checker_version !== 'string' || !/^[a-z0-9][a-z0-9._:/-]{0,119}$/.test(checker_version) ||
      typeof revision !== 'string' || !/^\d{1,10}$/.test(revision) ||
      (decision !== 'approve' && decision !== 'reject')) {
    throw new CollectionError(400, 'invalid_pipeline_review', 'Choose a saved review and a decision.');
  }
  const { data, error } = await db.rpc('pipeline_decide_owner_review', {
    p_item_type: item_type, p_item_id: item_id, p_checker_version: checker_version, p_revision: revision, p_decision: decision,
  });
  if (error || typeof data !== 'boolean') {
    throw new CollectionError(502, 'pipeline_review_save_failed', 'The decision could not be confirmed. Refresh the queue before trying again.');
  }
  if (!data) throw new CollectionError(409, 'pipeline_review_conflict', 'This item changed or was already decided. Refresh the queue before deciding.');
  return { pipelineDecision: { item_type, item_id, checker_version, revision, decision } satisfies PipelineReviewIdentity & { decision: PipelineReviewDecision } };
}

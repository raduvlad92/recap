import { postgresAnalysisStore } from '../../../shared/analysis';
import { dbFromEnv, eq } from '../../../shared/db';
import { errorMessage, log } from '../../../shared/log';
import { readySegments } from '../../../shared/postgres-analysis';
import { loadService } from '../../../shared/service';
import { parseMessage, type BaseEnv, type DraftKind, type PipelineMessage } from '../../../shared/types';
import { runChecks, sweepChecks, type CheckerDeps, type KeywordItem, type TakeawayItem } from './checker';
import { EXPIRED_REASON, expireOwnerReviews, type WaitingReview } from './expiry';

export interface Env extends BaseEnv {
  OPENROUTER_API_KEY: string;
}

function deps(env: Env): CheckerDeps {
  const db = dbFromEnv(env);
  const scope = (videoId: string, version: string) => `${eq('video_id', videoId)}&${eq('version', version)}`;
  return {
    store: {
      ...postgresAnalysisStore(db, 'checker'),
      segments: videoId => readySegments(db, videoId),
      video: async videoId => {
        const row = (await db.select<{ title: string; pipeline_channels: { title: string | null } | null }>('pipeline_videos',
          `select=title,pipeline_channels(title)&${eq('video_id', videoId)}`))[0];
        return { title: row?.title ?? '', channel: row?.pipeline_channels?.title ?? null };
      },
      takeaways: (videoId, version) => db.select<TakeawayItem>('pipeline_takeaways', `select=id,text,quote,segment_from,segment_to&${scope(videoId, version)}&order=position`),
      keywords: (videoId, version) => db.select<KeywordItem>('pipeline_keywords', `select=id,name,kind,segments&${scope(videoId, version)}&order=relevance.desc`),
      saveVerdicts: async rows => { await db.insert('pipeline_verdicts', rows, { onConflict: 'item_type,item_id,checker_version', merge: true }); },
      pending: (checkerVersion, limit, now) => db.rpc<Array<{ video_id: string; kind: DraftKind; version: string }>>('pipeline_pending_checks', {
        p_checker_version: checkerVersion, p_limit: limit, p_now: now.toISOString(),
      }),
    },
    apiKey: env.OPENROUTER_API_KEY,
    now: () => new Date(),
  };
}

/** Reject borderline items nobody decided in time, and keep the owner's queue under its cap.
 * Runs whether or not the checker is switched on; a failure only skips this pass. */
async function expireReviews(env: Env): Promise<void> {
  const db = dbFromEnv(env);
  try {
    const result = await expireOwnerReviews({
      service: () => loadService(db, 'checker'),
      now: () => new Date(),
      reviews: {
        waiting: () => db.select<WaitingReview>('pipeline_owner_review_queue',
          'select=item_type,item_id,checker_version,created_at&order=created_at.asc,item_type.asc,item_id.asc&limit=1000'),
        expire: async (r, at) => (await db.update('pipeline_verdicts',
          `${eq('item_type', r.item_type)}&${eq('item_id', r.item_id)}&${eq('checker_version', r.checker_version)}&verdict=eq.borderline&owner_decision=is.null`,
          { owner_decision: 'reject', owner_decided_at: at.toISOString(), decision_reason: EXPIRED_REASON })).length > 0,
      },
    });
    if (result.expired) log('checker', 'owner_reviews_expired', result);
  } catch (error) {
    log('checker', 'owner_review_expiry_failed', { error: errorMessage(error) });
  }
}

export default {
  async queue(batch, env): Promise<void> {
    const drafts = batch.messages.flatMap(m => {
      const p = parseMessage(m.body);
      return p?.type === 'drafts.ready' ? [{ videoId: p.videoId, kind: p.kind, version: p.version }] : [];
    });
    try {
      await runChecks(deps(env), drafts);
      batch.ackAll();
    } catch (error) {
      log('checker', 'queue_batch_failed', { error: errorMessage(error) });
      batch.retryAll({ delaySeconds: 300 });
    }
    await expireReviews(env);
  },
  async scheduled(_controller, env): Promise<void> {
    // Expire after the sweep, so items it just added count toward the cap at once.
    try { await sweepChecks(deps(env)); } finally { await expireReviews(env); }
  },
} satisfies ExportedHandler<Env, PipelineMessage>;

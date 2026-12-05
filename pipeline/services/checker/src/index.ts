import { postgresAnalysisStore } from '../../../shared/analysis';
import { dbFromEnv, eq } from '../../../shared/db';
import { errorMessage, log } from '../../../shared/log';
import { readySegments } from '../../../shared/postgres-analysis';
import { parseMessage, type BaseEnv, type DraftKind, type PipelineMessage } from '../../../shared/types';
import { runChecks, sweepChecks, type CheckerDeps, type KeywordItem, type TakeawayItem } from './checker';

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
  },
  async scheduled(_controller, env): Promise<void> {
    await sweepChecks(deps(env));
  },
} satisfies ExportedHandler<Env, PipelineMessage>;

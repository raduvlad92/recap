import { postgresAnalysisStore } from '../../../shared/analysis';
import { dbFromEnv } from '../../../shared/db';
import { errorMessage, log } from '../../../shared/log';
import { pendingVideos, readySource, replaceRows } from '../../../shared/postgres-analysis';
import { parseMessage, type BaseEnv, type PipelineMessage } from '../../../shared/types';
import { runKeywords, sweepKeywords, type KeywordsDeps } from './keywords';

export interface Env extends BaseEnv {
  OPENROUTER_API_KEY: string;
  CHECKER_QUEUE: Queue<PipelineMessage>;
}

function deps(env: Env): KeywordsDeps {
  const db = dbFromEnv(env);
  return {
    store: {
      ...postgresAnalysisStore(db, 'keywords'),
      source: videoId => readySource(db, videoId),
      replaceKeywords: (videoId, version, rows) => replaceRows(db, 'pipeline_keywords', videoId, version, rows),
      pending: (version, limit, now) => pendingVideos(db, 'keywords', version, limit, now),
    },
    apiKey: env.OPENROUTER_API_KEY,
    send: async messages => { await env.CHECKER_QUEUE.sendBatch(messages.map(body => ({ body }))); },
    now: () => new Date(),
  };
}

export default {
  async queue(batch, env): Promise<void> {
    const ids = batch.messages.flatMap(m => { const p = parseMessage(m.body); return p?.type === 'transcript.ready' ? [p.videoId] : []; });
    try {
      await runKeywords(deps(env), ids);
      batch.ackAll();
    } catch (error) {
      log('keywords', 'queue_batch_failed', { error: errorMessage(error) });
      batch.retryAll({ delaySeconds: 300 });
    }
  },
  async scheduled(_controller, env): Promise<void> {
    await sweepKeywords(deps(env));
  },
} satisfies ExportedHandler<Env, PipelineMessage>;

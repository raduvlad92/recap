import { WorkerEntrypoint } from 'cloudflare:workers';
import { extractMedia, type MediaExtractor } from '../../../shared/instagram-extraction';
import type { InstagramAsset } from '../../../shared/instagram-media';
import { postgresAnalysisStore } from '../../../shared/analysis';
import { dbFromEnv } from '../../../shared/db';
import { errorMessage, log } from '../../../shared/log';
import { pendingVideos, readySource, replaceRows } from '../../../shared/postgres-analysis';
import { parseMessage, type BaseEnv, type PipelineMessage } from '../../../shared/types';
import { runGuides } from './guides';
import { runTakeaways, sweepTakeaways, type TakeawaysDeps } from './takeaways';

export interface Env extends BaseEnv {
  OPENROUTER_API_KEY: string;
  MEDIA: MediaBinding;
  CHECKER_QUEUE: Queue<PipelineMessage>;
}

/** Internal access to the existing capped OpenRouter key, for media extraction only. */
export class InstagramMediaAI extends WorkerEntrypoint<Env> implements MediaExtractor {
  extract(assets: InstagramAsset[], offset?: number, total?: number, allowClips = false) {
    return extractMedia(this.env.OPENROUTER_API_KEY, assets, offset, total, allowClips ? this.env.MEDIA : undefined);
  }
}

function deps(env: Env): TakeawaysDeps {
  const db = dbFromEnv(env);
  return {
    store: {
      ...postgresAnalysisStore(db, 'takeaways'),
      source: videoId => readySource(db, videoId),
      replaceTakeaways: (videoId, version, rows) => replaceRows(db, 'pipeline_takeaways', videoId, version, rows),
      pending: (version, limit, now) => pendingVideos(db, 'takeaways', version, limit, now),
    },
    apiKey: env.OPENROUTER_API_KEY,
    send: async messages => { await env.CHECKER_QUEUE.sendBatch(messages.map(body => ({ body }))); },
    now: () => new Date(),
  };
}

export default {
  async queue(batch, env, ctx): Promise<void> {
    const ids = batch.messages.flatMap(m => { const p = parseMessage(m.body); return p?.type === 'transcript.ready' ? [p.videoId] : []; });
    ctx.waitUntil(runGuides(dbFromEnv(env), env.OPENROUTER_API_KEY, ids).catch(error => {
      log('guides', 'queue_failed', { error: errorMessage(error) });
    }));
    try {
      await runTakeaways(deps(env), ids);
      batch.ackAll();
    } catch (error) {
      log('takeaways', 'queue_batch_failed', { error: errorMessage(error) });
      batch.retryAll({ delaySeconds: 300 });
    }
  },
  async scheduled(_controller, env, ctx): Promise<void> {
    ctx.waitUntil(runGuides(dbFromEnv(env), env.OPENROUTER_API_KEY).catch(error => {
      log('guides', 'sweep_failed', { error: errorMessage(error) });
    }));
    await sweepTakeaways(deps(env));
  },
} satisfies ExportedHandler<Env, PipelineMessage>;

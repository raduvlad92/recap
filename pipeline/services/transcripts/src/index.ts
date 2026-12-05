import { getDatasetItems, getRun, startRun } from '../../../shared/apify';
import { dbFromEnv, eq, inList, type Db } from '../../../shared/db';
import { errorMessage, log } from '../../../shared/log';
import { checkBudget, loadService, recordSpend } from '../../../shared/service';
import { parseMessage, type BaseEnv, type PipelineMessage } from '../../../shared/types';
import { processRun, requestTranscripts, sweep, webhookRunId, type RunRow, type TranscriptsDeps, type TranscriptsStore } from './transcripts';

export interface Env extends BaseEnv {
  APIFY_TOKEN: string;
  WEBHOOK_URL?: string;
  TAKEAWAYS_QUEUE: Queue<PipelineMessage>;
  KEYWORDS_QUEUE: Queue<PipelineMessage>;
}

const enc = encodeURIComponent;

export function postgresStore(db: Db): TranscriptsStore {
  return {
    service: () => loadService(db, 'transcripts'),
    claim: async (videoIds, now) => {
      const rows = await db.rpc<Array<string | Record<string, string>>>('pipeline_claim_transcripts', { p_video_ids: videoIds, p_now: now.toISOString() });
      return (rows ?? []).map(row => typeof row === 'string' ? row : String(Object.values(row)[0]));
    },
    budget: (service, estimate) => checkBudget(db, service, estimate),
    recordSpend: entry => recordSpend(db, entry, { replace: true }),
    insertRun: async run => { await db.insert('pipeline_apify_runs', [run]); },
    updateRun: async (runId, patch) => { await db.update('pipeline_apify_runs', eq('run_id', runId), patch); },
    run: async runId => (await db.select<RunRow>('pipeline_apify_runs', `${eq('run_id', runId)}&select=run_id,dataset_id,video_ids,status,processed_at`))[0] ?? null,
    openRuns: limit => db.select<RunRow>('pipeline_apify_runs', `select=run_id,dataset_id,video_ids,status,processed_at&processed_at=is.null&order=started_at.asc&limit=${limit}`),
    states: videoIds => videoIds.length
      ? db.select('pipeline_transcripts', `select=video_id,attempts,run_id&${inList('video_id', videoIds)}`)
      : Promise.resolve([]),
    updateTranscripts: async (videoIds, patch, expectedRunId) => {
      if (!videoIds.length) return;
      const run = expectedRunId === undefined ? '' : expectedRunId === null ? '&run_id=is.null' : `&${eq('run_id', expectedRunId)}`;
      await db.update('pipeline_transcripts', inList('video_id', videoIds) + run, patch);
    },
    staleRequested: before => db.select('pipeline_transcripts', `select=video_id,run_id&status=eq.requested&requested_at=lt.${enc(before)}&limit=100`),
    recentVideoIds: async (since, limit) => (await db.select<{ video_id: string }>('pipeline_videos',
      `select=video_id&discovered_at=gte.${enc(since)}&is_short=not.is.true&order=discovered_at.desc&limit=${limit}`)).map(r => r.video_id),
  };
}

function deps(env: Env): TranscriptsDeps {
  const token = env.APIFY_TOKEN;
  return {
    store: postgresStore(dbFromEnv(env)),
    apify: {
      startRun: start => startRun({ ...start, token }),
      getRun: runId => getRun(token, runId),
      getDatasetItems: (datasetId, offset, limit) => getDatasetItems(token, datasetId, offset, limit),
    },
    send: async messages => {
      const batch = messages.map(body => ({ body }));
      await Promise.all([env.TAKEAWAYS_QUEUE.sendBatch(batch), env.KEYWORDS_QUEUE.sendBatch(batch)]);
    },
    now: () => new Date(),
    ...(env.WEBHOOK_URL ? { webhookUrl: env.WEBHOOK_URL } : {}),
  };
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/health') return new Response('ok');
    if (request.method !== 'POST' || url.pathname !== '/apify/webhook') return new Response('Not found', { status: 404 });
    const text = await request.text();
    let body: unknown = null;
    try { body = text.length <= 100_000 ? JSON.parse(text) : null; } catch { body = null; }
    const runId = webhookRunId(body);
    if (!runId) return new Response('Bad request', { status: 400 });
    ctx.waitUntil(processRun(deps(env), runId).catch(error => log('transcripts', 'webhook_failed', { runId, error: errorMessage(error) })));
    return new Response('Accepted', { status: 202 });
  },

  async queue(batch, env): Promise<void> {
    const ids: string[] = [];
    for (const message of batch.messages) {
      const parsed = parseMessage(message.body);
      if (parsed?.type === 'video.found') ids.push(parsed.videoId);
    }
    try {
      await requestTranscripts(deps(env), ids);
      batch.ackAll();
    } catch (error) {
      log('transcripts', 'queue_batch_failed', { messages: batch.messages.length, error: errorMessage(error) });
      batch.retryAll({ delaySeconds: 300 });
    }
  },

  async scheduled(_controller, env): Promise<void> {
    await sweep(deps(env));
  },
} satisfies ExportedHandler<Env, PipelineMessage>;

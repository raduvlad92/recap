import { SOCIAL_POST_ID } from '../../../shared/source-ids';
import { youtubeTranscriptInput, TERMINAL_RUN_STATUSES, type ApifyRun, type StartRun } from '../../../shared/apify';
import { backoffMs, errorMessage, log, nextMonthStartIso } from '../../../shared/log';
import { numberSetting, stringSetting, type BudgetCheck, type ServiceRow, type SpendEntry } from '../../../shared/service';
import { TRANSCRIPT_MAX_ATTEMPTS } from '../../../shared/transcript-skip';
import { VIDEO_ID, type PipelineMessage } from '../../../shared/types';
import { itemOutcome, itemVideoId } from './items';

export interface RunRow {
  run_id: string;
  dataset_id: string | null;
  video_ids: string[];
  status: string;
  processed_at: string | null;
}
export interface TranscriptState { video_id: string; attempts: number; run_id: string | null }

/** Everything the service needs from the database. */
export interface TranscriptsStore {
  service(): Promise<ServiceRow>;
  /** pipeline_claim_transcripts: new or due, non-Short videos. */
  claim(videoIds: string[], now: Date): Promise<string[]>;
  budget(service: ServiceRow, estimateUsd: number): Promise<BudgetCheck>;
  recordSpend(entry: SpendEntry): Promise<void>;
  insertRun(run: Omit<RunRow, 'processed_at'>): Promise<void>;
  updateRun(runId: string, patch: Record<string, unknown>): Promise<void>;
  run(runId: string): Promise<RunRow | null>;
  openRuns(limit: number): Promise<RunRow[]>;
  states(videoIds: string[]): Promise<TranscriptState[]>;
  /** Update transcript rows. `expectedRunId`: undefined = any, null = no run, string = that run only. */
  updateTranscripts(videoIds: string[], patch: Record<string, unknown>, expectedRunId?: string | null): Promise<void>;
  staleRequested(beforeIso: string): Promise<Array<{ video_id: string; run_id: string | null; attempts?: number }>>;
  recentVideoIds(sinceIso: string, limit: number): Promise<string[]>;
}

export interface ApifyClient {
  startRun(start: Omit<StartRun, 'token' | 'fetcher'>): Promise<ApifyRun>;
  getRun(runId: string): Promise<ApifyRun>;
  getDatasetItems(datasetId: string, offset: number, limit: number): Promise<unknown[]>;
}

export interface TranscriptsDeps {
  store: TranscriptsStore;
  preparePosts?: (ids: string[], now: Date, service: ServiceRow) => Promise<string[]>;
  apify: ApifyClient;
  /** Sends to both the takeaways and the keywords inboxes. */
  send: (messages: PipelineMessage[]) => Promise<void>;
  now: () => Date;
  webhookUrl?: string;
}

const HOUR = 3_600_000;

/** When to try again after a failed attempt, or null once the last retry (a day later) has failed. */
export function retryAt(attempts: number, now: Date): string | null {
  return attempts < TRANSCRIPT_MAX_ATTEMPTS ? new Date(now.getTime() + backoffMs(attempts)).toISOString() : null;
}

function settings(service: ServiceRow) {
  return {
    actorId: stringSetting(service, 'apifyActorId', 'h7sDV53CddomktSi5', /^[A-Za-z0-9~_-]{3,60}$/),
    // The `latest` tag cannot be deleted the way a numbered build can (0.0.340 was, 30 December 2026).
    build: stringSetting(service, 'apifyBuild', 'latest', /^(?:\d+\.\d+\.\d+|latest)$/),
    perRun: numberSetting(service, 'maxVideosPerRun', 25, 1, 50),
    price: numberSetting(service, 'estimatedUsdPerVideo', 0.006, 0.0001, 0.1),
    // Kept in the database so the public repository does not carry the account URL.
    webhookUrl: stringSetting(service, 'webhookUrl', '', /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)*\.workers\.dev\/apify\/webhook$/),
  };
}

/** Claim the given videos and start one Apify run per chunk. */
export async function requestTranscripts(deps: TranscriptsDeps, videoIds: string[]) {
  const service = await deps.store.service();
  if (!service.enabled) return { skipped: 'disabled' as const, runs: [] as string[] };
  const now = deps.now();
  const postIds = [...new Set(videoIds.filter(id => SOCIAL_POST_ID.test(id)))];
  const ids = [...new Set(videoIds.filter(id => VIDEO_ID.test(id)))];
  const readyPosts = postIds.length && deps.preparePosts ? await deps.preparePosts(postIds, now, service).catch(error => {
    log('transcripts', 'post_preparation_failed', { error: errorMessage(error) });
    return [];
  }) : [];
  if (readyPosts.length) await deps.send(readyPosts.map(videoId => ({ v: 1, type: 'transcript.ready', videoId })));
  if (!ids.length) return { claimed: 0, runs: [] as string[] };
  const claimed = await deps.store.claim(ids, now);
  const { actorId, build, perRun, price } = settings(service);
  const webhookUrl = settings(service).webhookUrl || deps.webhookUrl;
  const runs: string[] = [];
  for (let start = 0; start < claimed.length; start += perRun) {
    const chunk = claimed.slice(start, start + perRun);
    const estimate = chunk.length * price;
    try {
      const budget = await deps.store.budget(service, estimate);
      if (!budget.allowed) {
        await deps.store.updateTranscripts(chunk, {
          status: 'failed', error: 'monthly budget reached', next_attempt_at: nextMonthStartIso(now), updated_at: now.toISOString(),
        });
        log('transcripts', 'budget_reached', { videos: chunk.length, spentUsd: budget.spentUsd, budgetUsd: budget.budgetUsd });
        continue;
      }
      const run = await deps.apify.startRun({
        actorId, build, input: youtubeTranscriptInput(chunk), maxItems: chunk.length,
        maxTotalChargeUsd: estimate * 2, timeoutSecs: 300, ...(webhookUrl ? { webhookUrl } : {}),
      });
      await deps.store.insertRun({ run_id: run.id, dataset_id: run.defaultDatasetId, video_ids: chunk, status: run.status });
      await deps.store.updateTranscripts(chunk, { run_id: run.id, updated_at: now.toISOString() });
      runs.push(run.id);
      log('transcripts', 'run_started', { runId: run.id, videos: chunk.length });
    } catch (error) {
      const message = errorMessage(error);
      log('transcripts', 'run_start_failed', { videos: chunk.length, error: message });
      const states = await deps.store.states(chunk).catch(() => [] as TranscriptState[]);
      for (const videoId of chunk) {
        const attempts = states.find(s => s.video_id === videoId)?.attempts ?? 1;
        await deps.store.updateTranscripts([videoId], {
          status: 'failed', error: message.slice(0, 500), updated_at: now.toISOString(), next_attempt_at: retryAt(attempts, now),
        }).catch(() => undefined);
      }
    }
  }
  return { claimed: claimed.length, runs };
}

/** Read a finished run and record one outcome per requested video. Idempotent. */
export async function processRun(deps: TranscriptsDeps, runId: string) {
  const row = await deps.store.run(runId);
  if (!row || row.processed_at) return { skipped: true as const };
  const run = await deps.apify.getRun(runId);
  const now = deps.now(), nowIso = now.toISOString();
  if (!TERMINAL_RUN_STATUSES.has(run.status)) {
    if (run.status !== row.status) await deps.store.updateRun(runId, { status: run.status });
    return { done: false as const, status: run.status };
  }
  const { price } = settings(await deps.store.service());
  await deps.store.recordSpend({
    service: 'transcripts', provider: 'apify', ref: runId,
    usd: run.usageTotalUsd ?? row.video_ids.length * price, estimated: run.usageTotalUsd === null,
  });
  const datasetId = run.defaultDatasetId ?? row.dataset_id;
  const byId = new Map<string, Record<string, unknown>>();
  if (datasetId) {
    for (let offset = 0; offset < row.video_ids.length + 5; offset += 5) {
      const page = await deps.apify.getDatasetItems(datasetId, offset, 5);
      for (const value of page) {
        if (!value || typeof value !== 'object') continue;
        const item = value as Record<string, unknown>;
        const id = itemVideoId(item);
        if (id && row.video_ids.includes(id) && !byId.has(id)) byId.set(id, item);
      }
      if (page.length < 5) break;
    }
  }
  const attempts = new Map((await deps.store.states(row.video_ids)).map(s => [s.video_id, s.attempts]));
  const ready: string[] = [];
  const counts: Record<string, number> = {};
  for (const videoId of row.video_ids) {
    const tries = attempts.get(videoId) ?? 1;
    const item = byId.get(videoId);
    let patch: Record<string, unknown>;
    if (!item) {
      patch = {
        status: 'failed', error: run.status === 'SUCCEEDED' ? 'not returned by Apify' : `Apify run ${run.status.toLowerCase()}`,
        next_attempt_at: retryAt(tries, now),
      };
    } else {
      const outcome = await itemOutcome(item);
      switch (outcome.status) {
        case 'ready':
          patch = {
            status: 'ready', segments: outcome.segments, segment_count: outcome.segments.length, char_count: outcome.charCount,
            text_sha256: outcome.textSha256, language: outcome.language, duration_seconds: outcome.durationSeconds,
            ready_at: nowIso, error: null, next_attempt_at: null,
          };
          ready.push(videoId);
          break;
        case 'short':
          patch = { status: 'short', duration_seconds: outcome.durationSeconds, error: null, next_attempt_at: null };
          break;
        case 'unavailable':
          patch = { status: 'unavailable', error: outcome.reason, next_attempt_at: null };
          break;
        case 'no_captions':
          patch = {
            status: 'no_captions', duration_seconds: outcome.durationSeconds, error: 'no captions yet',
            next_attempt_at: tries === 1 ? new Date(now.getTime() + 6 * HOUR).toISOString() : tries === 2 ? new Date(now.getTime() + 24 * HOUR).toISOString() : null,
          };
          break;
      }
    }
    counts[String(patch.status)] = (counts[String(patch.status)] ?? 0) + 1;
    await deps.store.updateTranscripts([videoId], { ...patch, updated_at: nowIso }, runId);
  }
  if (ready.length) await deps.send(ready.map(videoId => ({ v: 1, type: 'transcript.ready', videoId })));
  await deps.store.updateRun(runId, {
    status: run.status, dataset_id: datasetId, usage_usd: run.usageTotalUsd, finished_at: run.finishedAt ?? nowIso, processed_at: nowIso,
  });
  log('transcripts', 'run_processed', { runId, status: run.status, usageUsd: run.usageTotalUsd, ...counts });
  return { done: true as const, status: run.status, ready };
}

/** Every five minutes: finish open runs (even while switched off, since they are
 * already paid), expire stuck requests, then request anything new or due. */
export async function sweep(deps: TranscriptsDeps) {
  for (const run of await deps.store.openRuns(20)) {
    await processRun(deps, run.run_id).catch(error => log('transcripts', 'run_process_failed', { runId: run.run_id, error: errorMessage(error) }));
  }
  const service = await deps.store.service();
  if (!service.enabled) return { skipped: 'disabled' as const };
  const now = deps.now();
  for (const row of await deps.store.staleRequested(new Date(now.getTime() - 2 * HOUR).toISOString())) {
    const run = row.run_id ? await deps.store.run(row.run_id) : null;
    if (run && !run.processed_at) continue;
    await deps.store.updateTranscripts([row.video_id], {
      status: 'failed', error: 'request expired', updated_at: now.toISOString(),
      next_attempt_at: Number(row.attempts ?? 1) < TRANSCRIPT_MAX_ATTEMPTS ? now.toISOString() : null,
    }, row.run_id);
  }
  const recent = await deps.store.recentVideoIds(new Date(now.getTime() - 30 * 24 * HOUR).toISOString(), 100);
  return requestTranscripts(deps, recent);
}

/** The run ID from an Apify webhook body, or null. The payload is only a hint:
 * processRun re-reads the run from Apify with our own token. */
export function webhookRunId(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null;
  const b = body as { eventData?: { actorRunId?: unknown }; resource?: { id?: unknown } };
  const id = b.eventData?.actorRunId ?? b.resource?.id;
  return typeof id === 'string' && /^[A-Za-z0-9]{8,40}$/.test(id) ? id : null;
}

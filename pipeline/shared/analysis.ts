import { eq, type Db } from './db';
import { backoffMs, errorMessage, log, mapLimit, nextMonthStartIso } from './log';
import { callJson, OpenRouterError, type JsonCall, type JsonResult } from './openrouter';
import { checkBudget, loadService, numberSetting, recordSpend, stringSetting, type BudgetCheck, type ServiceRow, type SpendEntry } from './service';
import type { ServiceName } from './types';

export type AnalysisService = Extract<ServiceName, 'takeaways' | 'keywords' | 'checker' | 'guides'>;

/** Database operations every analysis service shares. */
export interface AnalysisStore {
  service(): Promise<ServiceRow>;
  /** pipeline_claim_analysis with a 10-minute lease. */
  claim(videoId: string, version: string, now: Date): Promise<boolean>;
  attempts(videoId: string, version: string): Promise<number>;
  finish(videoId: string, version: string, patch: Record<string, unknown>): Promise<void>;
  budget(service: ServiceRow, estimateUsd: number): Promise<BudgetCheck>;
  recordSpend(entry: SpendEntry): Promise<void>;
}

export class BudgetReached extends Error { constructor() { super('monthly budget reached'); this.name = 'BudgetReached'; } }

/** A job that cannot start now; the run is not claimed. */
export class NotReady extends Error { constructor(reason: string) { super(reason); this.name = 'NotReady'; } }

export interface Job { videoId: string; version: string }

export interface JobContext {
  service: ServiceRow;
  now: Date;
  /** Throws BudgetReached unless this month's spend plus the estimate fits. */
  ensureBudget(estimateUsd: number): Promise<void>;
  /** One OpenRouter call; its charge is recorded whether it succeeds or fails. */
  call<T>(call: Omit<JsonCall, 'apiKey' | 'fetcher'>, estimateUsd: number): Promise<JsonResult<T>>;
}

export interface JobOutcome {
  model: string | null;
  note?: string;
  /** Runs after the job is saved as done, e.g. to notify the next service. */
  after?: () => Promise<void>;
  /** 'skipped' records a deliberate no-op; it is not picked up again. */
  status?: 'done' | 'skipped';
}

export interface RunJobsOptions<J extends Job> {
  name: AnalysisService;
  store: AnalysisStore;
  jobs: J[];
  apiKey: string;
  now: () => Date;
  /** Checked before claiming; false leaves the job for later without using an attempt. */
  ready?: (job: J) => Promise<boolean>;
  work: (job: J, context: JobContext) => Promise<JobOutcome>;
  callJson?: typeof callJson;
  concurrency?: number;
}

export interface RunJobsResult { skipped?: 'disabled'; done: number; failed: number; notReady: number; notClaimed: number; stopped: boolean }

/** Claim, budget, call, record spend, finish: the loop shared by the analysis jobs. */
export async function runJobs<J extends Job>(options: RunJobsOptions<J>): Promise<RunJobsResult> {
  const result: RunJobsResult = { done: 0, failed: 0, notReady: 0, notClaimed: 0, stopped: false };
  const service = await options.store.service();
  if (!service.enabled) return { ...result, skipped: 'disabled' };
  const call = options.callJson ?? callJson;
  const unique = [...new Map(options.jobs.map(job => [job.videoId + '|' + job.version, job])).values()];

  await mapLimit(unique, options.concurrency ?? 3, async job => {
    if (result.stopped) return;
    if (options.ready && !(await options.ready(job))) { result.notReady++; return; }
    const now = options.now();
    if (!(await options.store.claim(job.videoId, job.version, now))) { result.notClaimed++; return; }
    let costUsd = 0;
    const spend = async (usd: number, ref: string, estimated: boolean) => {
      costUsd += usd;
      await options.store.recordSpend({ service: options.name, provider: 'openrouter', ref, usd, estimated });
    };
    const context: JobContext = {
      service, now,
      ensureBudget: async estimate => { if (!(await options.store.budget(service, estimate)).allowed) throw new BudgetReached(); },
      call: async <T>(request: Omit<JsonCall, 'apiKey' | 'fetcher'>, estimateUsd: number) => {
        try {
          const response = await call<T>({ ...request, apiKey: options.apiKey });
          await spend(response.costUsd ?? estimateUsd, response.generationId, response.costUsd === null);
          return response;
        } catch (error) {
          if (error instanceof OpenRouterError && error.costUsd !== null) {
            await spend(error.costUsd, error.generationId ?? `failed:${job.videoId}:${now.getTime()}`, false);
          }
          throw error;
        }
      },
    };
    try {
      const outcome = await options.work(job, context);
      await options.store.finish(job.videoId, job.version, {
        status: outcome.status ?? 'done', finished_at: options.now().toISOString(), model: outcome.model, cost_usd: round(costUsd),
        error: null, lease_until: null, next_attempt_at: null,
      });
      result.done++;
      await outcome.after?.().catch(afterError => log(options.name, 'after_failed', { videoId: job.videoId, error: errorMessage(afterError) }));
      log(options.name, 'job_done', { videoId: job.videoId, version: job.version, costUsd: round(costUsd), ...(outcome.note ? { note: outcome.note } : {}) });
    } catch (error) {
      result.failed++;
      const message = errorMessage(error);
      let next: string | null;
      if (error instanceof BudgetReached) next = nextMonthStartIso(now);
      else if (error instanceof OpenRouterError && error.budgetStop) { next = new Date(now.getTime() + 6 * 3_600_000).toISOString(); result.stopped = true; }
      else next = new Date(now.getTime() + backoffMs(await options.store.attempts(job.videoId, job.version).catch(() => 1))).toISOString();
      await options.store.finish(job.videoId, job.version, {
        status: 'failed', finished_at: options.now().toISOString(), cost_usd: round(costUsd),
        error: message.slice(0, 500), lease_until: null, next_attempt_at: next,
      }).catch(finishError => log(options.name, 'finish_failed', { videoId: job.videoId, error: errorMessage(finishError) }));
      log(options.name, 'job_failed', { videoId: job.videoId, version: job.version, error: message, nextAttemptAt: next });
    }
  });
  return result;
}

const round = (usd: number) => Math.round(usd * 1e6) / 1e6;

export function postgresAnalysisStore(db: Db, name: AnalysisService): AnalysisStore {
  const key = (videoId: string, version: string) => `${eq('service', name)}&${eq('video_id', videoId)}&${eq('version', version)}`;
  return {
    service: () => loadService(db, name),
    claim: async (videoId, version, now) => (await db.rpc<boolean>('pipeline_claim_analysis', {
      p_service: name, p_video_id: videoId, p_version: version, p_lease_seconds: 600, p_now: now.toISOString(),
    })) === true,
    attempts: async (videoId, version) => (await db.select<{ attempts: number }>('pipeline_analysis_runs', `select=attempts&${key(videoId, version)}`))[0]?.attempts ?? 1,
    finish: async (videoId, version, patch) => { await db.update('pipeline_analysis_runs', key(videoId, version), patch); },
    budget: (service, estimate) => checkBudget(db, service, estimate),
    recordSpend: entry => recordSpend(db, entry),
  };
}

/** Model and pricing settings shared by the three services. */
export function modelSettings(service: ServiceRow, defaults: { model: string; input: number; output: number; maxTokens: number }) {
  return {
    model: stringSetting(service, 'model', defaults.model, /^[a-z0-9-]+\/[A-Za-z0-9._:-]{1,100}$/),
    inputUsdPerMillion: numberSetting(service, 'inputUsdPerMillion', defaults.input, 0, 100),
    outputUsdPerMillion: numberSetting(service, 'outputUsdPerMillion', defaults.output, 0, 200),
    maxTokens: numberSetting(service, 'maxOutputTokens', defaults.maxTokens, 200, 16_000),
    maxCharsPerCall: numberSetting(service, 'maxCharsPerCall', 120_000, 5_000, 600_000),
    reasoningEffort: (['low', 'medium', 'high'] as const).find(v => v === service.settings.reasoningEffort),
  };
}

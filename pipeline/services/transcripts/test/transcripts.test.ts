import { describe, expect, it } from 'vitest';
import type { ApifyRun } from '../../../shared/apify';
import type { ServiceRow, SpendEntry } from '../../../shared/service';
import type { PipelineMessage } from '../../../shared/types';
import { itemOutcome, itemVideoId, parseDuration } from '../src/items';
import { processRun, requestTranscripts, retryAt, sweep, webhookRunId, type RunRow, type TranscriptsDeps, type TranscriptsStore } from '../src/transcripts';

const srt = (text: string) => `1\n00:00:01,000 --> 00:00:04,000\n${text}\n`;
const NOW = new Date('2026-12-05T05:00:00Z');

describe('items', () => {
  it('finds the video ID in id, videoId or the URL', () => {
    expect(itemVideoId({ id: 'aaaaaaaaaaa' })).toBe('aaaaaaaaaaa');
    expect(itemVideoId({ videoId: 'bbbbbbbbbbb' })).toBe('bbbbbbbbbbb');
    expect(itemVideoId({ url: 'https://www.youtube.com/watch?v=ccccccccccc&t=1' })).toBe('ccccccccccc');
    expect(itemVideoId({ url: 'https://www.youtube.com/shorts/ddddddddddd' })).toBe('ddddddddddd');
    expect(itemVideoId({ url: 'https://example.com' })).toBeNull();
  });

  it('parses durations', () => {
    expect([parseDuration('01:02:03'), parseDuration('10:00'), parseDuration('45'), parseDuration(90), parseDuration('x')]).toEqual([3723, 600, 45, 90, null]);
  });

  it('turns captions into a ready transcript, preferring English', async () => {
    const outcome = await itemOutcome({
      id: 'aaaaaaaaaaa', duration: '00:12:30',
      subtitles: [{ language: 'de', srt: srt('Hallo Welt.') }, { language: 'en', srt: srt('The base model starts at 1,299 dollars.') }],
    });
    expect(outcome).toMatchObject({ status: 'ready', language: 'en', durationSeconds: 750, charCount: 39 });
    if (outcome.status !== 'ready') throw new Error('expected ready');
    expect(outcome.segments).toEqual([{ i: 1, start: 1, text: 'The base model starts at 1,299 dollars.' }]);
    expect(outcome.textSha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it('classifies Shorts, private videos and missing captions', async () => {
    expect((await itemOutcome({ duration: '00:00:59', subtitles: [{ srt: srt('hi') }] })).status).toBe('short');
    expect((await itemOutcome({ isShorts: true })).status).toBe('short');
    expect((await itemOutcome({ url: 'https://www.youtube.com/shorts/ddddddddddd' })).status).toBe('short');
    expect((await itemOutcome({ isMembersOnly: true, duration: '00:20:00' })).status).toBe('unavailable');
    expect((await itemOutcome({ duration: '00:20:00', subtitles: [] })).status).toBe('no_captions');
    expect((await itemOutcome({ duration: '00:20:00', subtitles: [{ srt: '  ' }] })).status).toBe('no_captions');
  });
});

describe('webhookRunId', () => {
  it('reads the run ID from Apify payloads and rejects anything else', () => {
    expect(webhookRunId({ eventData: { actorRunId: 'HG7ML7M8z78YcAPEB' } })).toBe('HG7ML7M8z78YcAPEB');
    expect(webhookRunId({ resource: { id: 'HG7ML7M8z78YcAPEB' } })).toBe('HG7ML7M8z78YcAPEB');
    expect(webhookRunId({ resource: { id: '../etc' } })).toBeNull();
    expect(webhookRunId(null)).toBeNull();
  });
});

interface Row { video_id: string; status: string; attempts: number; run_id: string | null; [key: string]: unknown }

function harness(options: { enabled?: boolean; budgetLeft?: number; perRun?: number; startFails?: (ids: string[]) => boolean } = {}) {
  const transcripts = new Map<string, Row>();
  const runs = new Map<string, RunRow & Record<string, unknown>>();
  const spend: SpendEntry[] = [];
  const sent: PipelineMessage[] = [];
  const started: string[][] = [];
  const apifyRuns = new Map<string, ApifyRun>();
  const datasets = new Map<string, unknown[]>();
  let spent = 0;
  const service: ServiceRow = {
    name: 'transcripts', enabled: options.enabled ?? true, monthly_budget_usd: options.budgetLeft ?? 1,
    settings: { maxVideosPerRun: options.perRun ?? 25, estimatedUsdPerVideo: 0.01 },
  };
  const store: TranscriptsStore = {
    service: async () => service,
    claim: async ids => ids.filter(id => {
      const row = transcripts.get(id);
      if (!row) { transcripts.set(id, { video_id: id, status: 'requested', attempts: 1, run_id: null }); return true; }
      if (['failed', 'no_captions'].includes(row.status) && typeof row.next_attempt_at === 'string' && row.next_attempt_at <= NOW.toISOString()) {
        Object.assign(row, { status: 'requested', attempts: row.attempts + 1, run_id: null }); return true;
      }
      return false;
    }),
    budget: async (_s, estimate) => ({ allowed: spent + estimate <= service.monthly_budget_usd, spentUsd: spent, budgetUsd: service.monthly_budget_usd, estimateUsd: estimate }),
    recordSpend: async entry => { spend.push(entry); spent += entry.usd; },
    insertRun: async run => { runs.set(run.run_id, { ...run, processed_at: null }); },
    updateRun: async (id, patch) => { Object.assign(runs.get(id)!, patch); },
    run: async id => runs.get(id) ?? null,
    openRuns: async () => [...runs.values()].filter(r => !r.processed_at),
    states: async ids => ids.flatMap(id => transcripts.get(id) ? [transcripts.get(id)!] : []),
    updateTranscripts: async (ids, patch, expected) => {
      for (const id of ids) {
        const row = transcripts.get(id);
        if (row && (expected === undefined || row.run_id === expected)) Object.assign(row, patch);
      }
    },
    staleRequested: async () => [...transcripts.values()].filter(r => r.status === 'requested' && r.stale === true),
    recentVideoIds: async () => ['aaaaaaaaaaa', 'bbbbbbbbbbb'],
  };
  let counter = 0;
  const deps: TranscriptsDeps = {
    store, now: () => NOW, webhookUrl: 'https://example.workers.dev/apify/webhook',
    send: async messages => { sent.push(...messages); },
    apify: {
      startRun: async start => {
        const ids = (start.input.startUrls as Array<{ url: string }>).map(u => u.url.slice(-11));
        if (options.startFails?.(ids)) throw new Error('Apify said no');
        started.push(ids);
        const run: ApifyRun = { id: `RUN${String(++counter).padStart(8, '0')}`, status: 'READY', defaultDatasetId: `DATA${String(counter).padStart(8, '0')}`, usageTotalUsd: null, finishedAt: null };
        apifyRuns.set(run.id, run);
        return run;
      },
      getRun: async id => apifyRuns.get(id)!,
      getDatasetItems: async (datasetId, offset, limit) => (datasets.get(datasetId) ?? []).slice(offset, offset + limit),
    },
  };
  return { deps, transcripts, runs, spend, sent, started, apifyRuns, datasets };
}

describe('requestTranscripts', () => {
  it('does nothing while switched off', async () => {
    const h = harness({ enabled: false });
    expect(await requestTranscripts(h.deps, ['aaaaaaaaaaa'])).toMatchObject({ skipped: 'disabled' });
    expect(h.started).toEqual([]);
  });

  it('claims once and splits into runs of maxVideosPerRun', async () => {
    const h = harness({ perRun: 2 });
    const ids = ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'too short'];
    const result = await requestTranscripts(h.deps, ids);
    expect(result).toMatchObject({ claimed: 3 });
    expect(h.started).toEqual([['aaaaaaaaaaa', 'bbbbbbbbbbb'], ['ccccccccccc']]);
    expect(h.transcripts.get('ccccccccccc')?.run_id).toBe('RUN00000002');
    expect(await requestTranscripts(h.deps, ids)).toMatchObject({ claimed: 0 });
  });

  it('waits for next month when the budget is spent, without calling Apify', async () => {
    const h = harness({ budgetLeft: 0.005 });
    await requestTranscripts(h.deps, ['aaaaaaaaaaa']);
    expect(h.started).toEqual([]);
    expect(h.transcripts.get('aaaaaaaaaaa')).toMatchObject({ status: 'failed', error: 'monthly budget reached', next_attempt_at: '2027-01-01T00:10:00.000Z' });
  });

  it('backs off a failed start and still starts the other chunks', async () => {
    const h = harness({ perRun: 1, startFails: ids => ids.includes('aaaaaaaaaaa') });
    await requestTranscripts(h.deps, ['aaaaaaaaaaa', 'bbbbbbbbbbb']);
    expect(h.transcripts.get('aaaaaaaaaaa')).toMatchObject({ status: 'failed', error: 'Apify said no', next_attempt_at: '2026-12-05T06:00:00.000Z' });
    expect(h.started).toEqual([['bbbbbbbbbbb']]);
  });
});

describe('processRun', () => {
  it('waits while the run is still going', async () => {
    const h = harness();
    await requestTranscripts(h.deps, ['aaaaaaaaaaa']);
    h.apifyRuns.get('RUN00000001')!.status = 'RUNNING';
    expect(await processRun(h.deps, 'RUN00000001')).toEqual({ done: false, status: 'RUNNING' });
    expect(h.runs.get('RUN00000001')).toMatchObject({ status: 'RUNNING', processed_at: null });
    expect(h.spend).toEqual([]);
  });

  it('records one outcome per video, the spend, and notifies only for ready transcripts', async () => {
    const h = harness();
    const ids = ['aaaaaaaaaaa', 'bbbbbbbbbbb', 'ccccccccccc', 'ddddddddddd'];
    await requestTranscripts(h.deps, ids);
    Object.assign(h.apifyRuns.get('RUN00000001')!, { status: 'SUCCEEDED', usageTotalUsd: 0.0212, finishedAt: '2026-12-05T05:02:00Z' });
    h.datasets.set('DATA00000001', [
      { id: 'aaaaaaaaaaa', duration: '00:12:00', subtitles: [{ language: 'en', srt: srt('First video talks about GPUs.') }] },
      { id: 'bbbbbbbbbbb', duration: '00:00:40', subtitles: [{ srt: srt('short') }] },
      { id: 'ccccccccccc', duration: '00:15:00', subtitles: [] },
      { id: 'zzzzzzzzzzz', duration: '00:15:00', subtitles: [{ srt: srt('not requested') }] },
    ]);
    const result = await processRun(h.deps, 'RUN00000001');
    expect(result).toMatchObject({ done: true, ready: ['aaaaaaaaaaa'] });
    expect(h.transcripts.get('aaaaaaaaaaa')).toMatchObject({ status: 'ready', segment_count: 1, language: 'en', duration_seconds: 720 });
    expect(h.transcripts.get('bbbbbbbbbbb')).toMatchObject({ status: 'short' });
    expect(h.transcripts.get('ccccccccccc')).toMatchObject({ status: 'no_captions', next_attempt_at: '2026-12-05T11:00:00.000Z' });
    expect(h.transcripts.get('ddddddddddd')).toMatchObject({ status: 'failed', error: 'not returned by Apify', next_attempt_at: '2026-12-05T06:00:00.000Z' });
    expect(h.sent).toEqual([{ v: 1, type: 'transcript.ready', videoId: 'aaaaaaaaaaa' }]);
    expect(h.spend).toEqual([{ service: 'transcripts', provider: 'apify', ref: 'RUN00000001', usd: 0.0212, estimated: false }]);
    expect(h.runs.get('RUN00000001')).toMatchObject({ status: 'SUCCEEDED', usage_usd: 0.0212, processed_at: NOW.toISOString() });
    expect(await processRun(h.deps, 'RUN00000001')).toEqual({ skipped: true });
    expect(h.sent).toHaveLength(1);
  });

  it('records an estimate when Apify reports no usage and fails videos of a failed run', async () => {
    const h = harness();
    await requestTranscripts(h.deps, ['aaaaaaaaaaa']);
    Object.assign(h.apifyRuns.get('RUN00000001')!, { status: 'FAILED', defaultDatasetId: null });
    await processRun(h.deps, 'RUN00000001');
    expect(h.spend).toEqual([{ service: 'transcripts', provider: 'apify', ref: 'RUN00000001', usd: 0.01, estimated: true }]);
    expect(h.transcripts.get('aaaaaaaaaaa')).toMatchObject({ status: 'failed', error: 'Apify run failed' });
  });

  it('ignores unknown runs', async () => {
    expect(await processRun(harness().deps, 'UNKNOWN0001')).toEqual({ skipped: true });
  });
});

describe('sweep', () => {
  it('finishes open runs, expires stale requests and requests recent videos', async () => {
    const h = harness();
    await requestTranscripts(h.deps, ['ccccccccccc']);
    Object.assign(h.apifyRuns.get('RUN00000001')!, { status: 'SUCCEEDED', usageTotalUsd: 0.005 });
    h.transcripts.set('eeeeeeeeeee', { video_id: 'eeeeeeeeeee', status: 'requested', attempts: 1, run_id: null, stale: true });
    const result = await sweep(h.deps);
    expect(h.runs.get('RUN00000001')?.processed_at).toBe(NOW.toISOString());
    expect(h.transcripts.get('eeeeeeeeeee')).toMatchObject({ status: 'failed', error: 'request expired' });
    expect(result).toMatchObject({ claimed: 2 });
    expect(h.started.at(-1)).toEqual(['aaaaaaaaaaa', 'bbbbbbbbbbb']);
  });

  it('still finishes paid runs while switched off, but starts nothing new', async () => {
    const h = harness();
    await requestTranscripts(h.deps, ['ccccccccccc']);
    Object.assign(h.apifyRuns.get('RUN00000001')!, { status: 'SUCCEEDED', usageTotalUsd: 0.005 });
    (await h.deps.store.service()).enabled = false;
    expect(await sweep(h.deps)).toEqual({ skipped: 'disabled' });
    expect(h.runs.get('RUN00000001')?.processed_at).toBe(NOW.toISOString());
    expect(h.started).toHaveLength(1);
  });
});

describe('retries', () => {
  it('retries after an hour, six hours and a day, then stops', () => {
    expect([1, 2, 3, 4, 5].map(attempts => retryAt(attempts, NOW))).toEqual([
      '2026-12-05T06:00:00.000Z', '2026-12-05T11:00:00.000Z', '2026-12-06T05:00:00.000Z', null, null,
    ]);
  });

  it('does not retry an expired request after its last attempt', async () => {
    const h = harness();
    h.transcripts.set('eeeeeeeeeee', { video_id: 'eeeeeeeeeee', status: 'requested', attempts: 4, run_id: null, stale: true });
    await sweep(h.deps);
    expect(h.transcripts.get('eeeeeeeeeee')).toMatchObject({ status: 'failed', error: 'request expired', next_attempt_at: null });
  });
});

describe('webhook address', () => {
  it('uses the address from settings, and ignores a malformed one', async () => {
    const seen: Array<string | undefined> = [];
    for (const webhookUrl of ['https://recap-pipeline-transcripts.example.workers.dev/apify/webhook', 'http://evil.test/x']) {
      const h = harness();
      (await h.deps.store.service()).settings.webhookUrl = webhookUrl;
      const startRun = h.deps.apify.startRun;
      h.deps.apify.startRun = async start => { seen.push(start.webhookUrl); return startRun(start); };
      await requestTranscripts(h.deps, ['aaaaaaaaaaa']);
    }
    expect(seen).toEqual(['https://recap-pipeline-transcripts.example.workers.dev/apify/webhook', 'https://example.workers.dev/apify/webhook']);
  });
});

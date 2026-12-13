import { describe, expect, it } from 'vitest';
import { runJobs, type AnalysisStore } from '../shared/analysis';
import { OpenRouterError, type callJson, type JsonResult } from '../shared/openrouter';
import type { ServiceRow, SpendEntry } from '../shared/service';
import type { PipelineMessage, Segment } from '../shared/types';
import { accuracyScale, checkJob, checkSystem, keywordCheckSystem, keywordPassages, keywordPrompt, mapVerdicts, runChecks, takeawayCheckSystem, type CheckerStore, type KeywordItem, type TakeawayItem, type VerdictRow } from '../services/checker/src/checker';
import { cleanKeywords, runKeywords, type KeywordRow, type KeywordsStore } from '../services/keywords/src/keywords';
import { applyRules, locateEvidence, runTakeaways, splitParts, validTakeaways, type TakeawayRow, type TakeawaysStore } from '../services/takeaways/src/takeaways';

const NOW = new Date('2026-12-05T06:00:00Z');
const SEGMENTS: Segment[] = [
  { i: 1, start: 0, text: 'Welcome back to the show.' },
  { i: 2, start: 5, text: 'Valve says the Steam Deck 2 costs 599 dollars.' },
  { i: 3, start: 10, text: 'It ships in March in the US and Canada.' },
  { i: 4, start: 15, text: 'This video is sponsored by a VPN.' },
];

/** In-memory analysis store shared by the tests. */
function baseStore(name: ServiceRow['name'], options: { enabled?: boolean; budget?: number; settings?: Record<string, unknown> } = {}) {
  const runs = new Map<string, Record<string, unknown>>();
  const spend: SpendEntry[] = [];
  const service: ServiceRow = { name, enabled: options.enabled ?? true, monthly_budget_usd: options.budget ?? 1, settings: options.settings ?? {} };
  const store: AnalysisStore = {
    service: async () => service,
    claim: async (videoId, version) => {
      const key = videoId + '|' + version, run = runs.get(key);
      if (run && run.status !== 'failed') return false;
      runs.set(key, { status: 'running', attempts: ((run?.attempts as number) ?? 0) + 1 });
      return true;
    },
    attempts: async (videoId, version) => (runs.get(videoId + '|' + version)?.attempts as number) ?? 1,
    finish: async (videoId, version, patch) => { Object.assign(runs.get(videoId + '|' + version)!, patch); },
    budget: async (_s, estimate) => {
      const spent = spend.reduce((sum, e) => sum + e.usd, 0);
      return { allowed: spent + estimate <= service.monthly_budget_usd, spentUsd: spent, budgetUsd: service.monthly_budget_usd, estimateUsd: estimate };
    },
    recordSpend: async entry => { spend.push(entry); },
  };
  return { store, runs, spend, service };
}

function fakeModel(answers: Array<unknown | Error>) {
  const calls: Array<Parameters<typeof callJson>[0]> = [];
  const fn = (async (call: Parameters<typeof callJson>[0]) => {
    calls.push(call);
    const next = answers.shift();
    if (next instanceof Error) throw next;
    return { value: next, generationId: `gen-${calls.length}`, model: call.model, provider: 'p', costUsd: 0.01, promptTokens: 1, completionTokens: 1 } satisfies JsonResult<unknown>;
  }) as typeof callJson;
  return { fn, calls };
}

describe('runJobs', () => {
  it('does nothing while switched off', async () => {
    const { store } = baseStore('takeaways', { enabled: false });
    const result = await runJobs({ name: 'takeaways', store, jobs: [{ videoId: 'aaaaaaaaaaa', version: 'tk1' }], apiKey: 'k', now: () => NOW, work: async () => { throw new Error('must not run'); } });
    expect(result.skipped).toBe('disabled');
  });

  it('records spend on success and on a failed call, then backs off', async () => {
    const { store, runs, spend } = baseStore('takeaways');
    const model = fakeModel([{ ok: true }, new OpenRouterError('invalid_json', 'bad', 0.02, 'gen-x')]);
    const work = async (_job: unknown, context: Parameters<Parameters<typeof runJobs>[0]['work']>[1]) => {
      await context.call({ model: 'm', system: 's', user: 'u', schemaName: 'x', schema: {}, maxTokens: 10 }, 0.05);
      await context.call({ model: 'm', system: 's', user: 'u', schemaName: 'x', schema: {}, maxTokens: 10 }, 0.05);
      return { model: 'm' };
    };
    const result = await runJobs({ name: 'takeaways', store, jobs: [{ videoId: 'aaaaaaaaaaa', version: 'tk1' }], apiKey: 'k', now: () => NOW, work, callJson: model.fn });
    expect(result).toMatchObject({ done: 0, failed: 1 });
    expect(spend.map(s => [s.ref, s.usd])).toEqual([['gen-1', 0.01], ['gen-x', 0.02]]);
    expect(runs.get('aaaaaaaaaaa|tk1')).toMatchObject({ status: 'failed', cost_usd: 0.03, next_attempt_at: '2026-12-05T07:00:00.000Z' });
  });

  it('pauses until next month when the budget is spent', async () => {
    const { store, runs } = baseStore('takeaways', { budget: 0.01 });
    await runJobs({ name: 'takeaways', store, jobs: [{ videoId: 'aaaaaaaaaaa', version: 'tk1' }], apiKey: 'k', now: () => NOW,
      work: async (_job, context) => { await context.ensureBudget(0.05); return { model: null }; } });
    expect(runs.get('aaaaaaaaaaa|tk1')).toMatchObject({ status: 'failed', error: 'monthly budget reached', next_attempt_at: '2027-01-01T00:10:00.000Z' });
  });

  it('stops the batch when the provider key limit is hit', async () => {
    const { store } = baseStore('takeaways');
    let calls = 0;
    const result = await runJobs({ name: 'takeaways', store, apiKey: 'k', now: () => NOW, concurrency: 1,
      jobs: [{ videoId: 'aaaaaaaaaaa', version: 'tk1' }, { videoId: 'bbbbbbbbbbb', version: 'tk1' }],
      work: async () => { calls++; throw new OpenRouterError('http_402', 'limit'); } });
    expect(result).toMatchObject({ failed: 1, stopped: true });
    expect(calls).toBe(1);
  });
});

function takeawaysHarness(answers: unknown[], settings: Record<string, unknown> = {}) {
  const base = baseStore('takeaways', { settings: { version: 'tk1', promptVariant: 'cited-v1', ...settings } });
  const saved = new Map<string, TakeawayRow[]>();
  const sent: PipelineMessage[] = [];
  const store: TakeawaysStore = {
    ...base.store,
    source: async videoId => videoId === 'aaaaaaaaaaa' ? { title: 'Steam Deck 2 news', segments: SEGMENTS } : null,
    replaceTakeaways: async (videoId, version, rows) => { saved.set(videoId + '|' + version, rows); },
    pending: async () => ['aaaaaaaaaaa'],
  };
  const model = fakeModel(answers);
  return { ...base, saved, sent, model, deps: { store, apiKey: 'k', now: () => NOW, callJson: model.fn, send: async (m: PipelineMessage[]) => { sent.push(...m); } } };
}

describe('takeaways', () => {
  it('validates citations and drops duplicates and bad ranges', () => {
    expect(validTakeaways({ takeaways: [
      { text: 'Valve says the Steam Deck 2 costs $599.', from: 2, to: 2 },
      { text: 'Valve says the Steam Deck 2 costs $599.', from: 2, to: 2 },
      { text: 'Out of range citation here.', from: 3, to: 9 },
      { text: 'short', from: 1, to: 1 },
    ] }, SEGMENTS, 5)).toEqual([{ text: 'Valve says the Steam Deck 2 costs $599.', from: 2, to: 2 }]);
  });

  it('drafts from the whole transcript in one call and inserts exact quotes', async () => {
    const h = takeawaysHarness([{ takeaways: [{ text: 'Valve says the Steam Deck 2 costs $599 and ships in March.', from: 2, to: 3 }] }]);
    const result = await runTakeaways(h.deps, ['aaaaaaaaaaa', 'zzzzzzzzzzz']);
    expect(result).toMatchObject({ done: 1, notReady: 1 });
    expect(h.model.calls).toHaveLength(1);
    expect(h.model.calls[0]!.user).toContain('[4] This video is sponsored by a VPN.');
    expect(h.saved.get('aaaaaaaaaaa|tk1')).toEqual([{
      video_id: 'aaaaaaaaaaa', version: 'tk1', position: 1, text: 'Valve says the Steam Deck 2 costs $599 and ships in March.',
      segment_from: 2, segment_to: 3, quote: 'Valve says the Steam Deck 2 costs 599 dollars. It ships in March in the US and Canada.', start_seconds: 5,
    }]);
    expect(h.sent).toEqual([{ v: 1, type: 'drafts.ready', videoId: 'aaaaaaaaaaa', kind: 'takeaways', version: 'tk1' }]);
    expect(h.runs.get('aaaaaaaaaaa|tk1')).toMatchObject({ status: 'done', cost_usd: 0.01 });
  });

  it('splits long transcripts into parts drafted together, then selects across the whole video', async () => {
    // 40 segments of about 200 characters render to about 8,300 characters: two parts at the 5,000 minimum.
    const long: Segment[] = Array.from({ length: 40 }, (_, n) => ({ i: n + 1, start: n * 10, text: `Segment ${n + 1} says the launch price is ${100 + n} dollars. ` + 'More detail. '.repeat(12) }));
    expect(splitParts(long, 5_000)).toHaveLength(2);
    const h = takeawaysHarness([
      { takeaways: [{ text: 'Segment 3 says the launch price is 102 dollars.', from: 3, to: 3 }] },
      { takeaways: [{ text: 'Segment 38 says the launch price is 137 dollars.', from: 38, to: 38 }] },
      { choices: [2] },
    ], { maxCharsPerCall: 5_000, maxTakeaways: 1 });
    h.deps.store.source = async () => ({ title: 'Long video', segments: long });
    await runTakeaways(h.deps, ['aaaaaaaaaaa']);
    expect(h.model.calls.map(c => c.schemaName)).toEqual(['takeaways', 'takeaways', 'selection']);
    expect(h.model.calls[1]!.user).toContain('[38]');
    expect(h.model.calls[0]!.user).not.toContain('[38]');
    expect(h.saved.get('aaaaaaaaaaa|tk1')).toMatchObject([{ position: 1, segment_from: 38, text: 'Segment 38 says the launch price is 137 dollars.' }]);
  });
});

describe('keywords', () => {
  it('keeps verbatim names only, merges duplicates and ranks by relevance', () => {
    const rows = cleanKeywords([
      { keywords: [
        { name: 'Steam Deck 2', kind: 'product', relevance: 0.9, segments: [2] },
        { name: 'steam deck 2', kind: 'product', relevance: 0.95, segments: [3, 2] },
        { name: 'Nintendo', kind: 'organization', relevance: 0.8, segments: [2] },
        { name: 'Valve', kind: 'organization', relevance: 7, segments: [2, 99] },
      ] },
    ], SEGMENTS, 15);
    expect(rows).toEqual([
      { name: 'Valve', kind: 'organization', relevance: 1, segments: [2] },
      { name: 'Steam Deck 2', kind: 'product', relevance: 0.95, segments: [2, 3] },
    ]);
  });

  it('stores the cleaned list and notifies the checker', async () => {
    const base = baseStore('keywords', { settings: { version: 'kw1' } });
    const saved: KeywordRow[] = [];
    const sent: PipelineMessage[] = [];
    const store: KeywordsStore = {
      ...base.store,
      source: async () => ({ title: 't', segments: SEGMENTS }),
      replaceKeywords: async (_v, _ver, rows) => { saved.push(...rows); },
      pending: async () => [],
    };
    const model = fakeModel([{ keywords: [{ name: 'Valve', kind: 'organization', relevance: 0.9, segments: [2] }] }]);
    await runKeywords({ store, apiKey: 'k', now: () => NOW, callJson: model.fn, send: async m => { sent.push(...m); } }, ['aaaaaaaaaaa']);
    expect(saved).toEqual([{ video_id: 'aaaaaaaaaaa', version: 'kw1', name: 'Valve', kind: 'organization', relevance: 0.9, segments: [2] }]);
    expect(sent).toEqual([{ v: 1, type: 'drafts.ready', videoId: 'aaaaaaaaaaa', kind: 'keywords', version: 'kw1' }]);
  });

  it('asks the two halves separately when one answer hits the output limit, and merges them', async () => {
    const base = baseStore('keywords', { settings: { version: 'kw1' } });
    const saved: KeywordRow[] = [];
    const store: KeywordsStore = {
      ...base.store,
      source: async () => ({ title: 't', segments: SEGMENTS }),
      replaceKeywords: async (_v, _ver, rows) => { saved.push(...rows); },
      pending: async () => [],
    };
    const tooLong = () => new OpenRouterError('length', 'The answer hit the output limit', 0.0025, 'gen-long');
    const model = fakeModel([
      tooLong(),
      { keywords: [{ name: 'Valve', kind: 'organization', relevance: 0.9, segments: [2] }] },
      { keywords: [{ name: 'Canada', kind: 'place', relevance: 0.4, segments: [3] }] },
    ]);
    await runKeywords({ store, apiKey: 'k', now: () => NOW, callJson: model.fn, send: async () => {} }, ['aaaaaaaaaaa']);
    expect(model.calls.map(c => String(c.user).match(/\[\d+\]/g))).toEqual([['[1]', '[2]', '[3]', '[4]'], ['[1]', '[2]'], ['[3]', '[4]']]);
    expect(saved.map(k => k.name)).toEqual(['Valve', 'Canada']);
    expect(base.spend.map(e => e.usd)).toEqual([0.0025, 0.01, 0.01]);

    // A half that overflows too is not split again: the job fails as before.
    const again = fakeModel([tooLong(), tooLong(), { keywords: [] }]);
    const result = await runKeywords({ store, apiKey: 'k', now: () => NOW, callJson: again.fn, send: async () => {} }, ['bbbbbbbbbbb']);
    expect(again.calls).toHaveLength(3);
    expect(result).toMatchObject({ done: 0, failed: 1 });
    expect(base.runs.get('bbbbbbbbbbb|kw1')).toMatchObject({ status: 'failed', error: 'The answer hit the output limit' });
  });
});

describe('checker', () => {
  it('maps verdicts and treats missing answers as borderline', () => {
    expect(mapVerdicts({ results: [
      { id: 1, verdict: 'supported', confidence: 0.9, reason: 'ok' },
      { id: 2, verdict: 'supported', confidence: 0.3, reason: 'weak' },
      { id: 3, verdict: 'unsupported', confidence: 0.8, reason: 'wrong price' },
    ] }, 4, 0.5).map(v => v.verdict)).toEqual(['pass', 'borderline', 'fail', 'borderline']);
  });

  it('fails rule-breaking items without AI and judges the rest in one call', async () => {
    const base = baseStore('checker', { settings: { version: 'ck1' } });
    const verdicts: VerdictRow[] = [];
    const takeaways: TakeawayItem[] = [
      { id: 11, text: 'Valve says the Steam Deck 2 costs $599.', quote: SEGMENTS[1]!.text, segment_from: 2, segment_to: 2 },
      { id: 12, text: 'Valve says the Steam Deck 2 costs $699.', quote: SEGMENTS[1]!.text, segment_from: 2, segment_to: 2 },
    ];
    const store: CheckerStore = {
      ...base.store,
      segments: async () => SEGMENTS,
      video: async () => ({ title: 'Steam Deck 2 news', channel: 'TechLinked' }),
      takeaways: async () => takeaways,
      keywords: async () => [] as KeywordItem[],
      saveVerdicts: async rows => { verdicts.push(...rows); },
      pending: async () => [],
    };
    const model = fakeModel([{ results: [{ id: 1, verdict: 'supported', confidence: 0.92, reason: 'Price and name match.' }] }]);
    const result = await runChecks({ store, apiKey: 'k', now: () => NOW, callJson: model.fn }, [{ videoId: 'aaaaaaaaaaa', kind: 'takeaways', version: 'tk1' }]);
    expect(result).toMatchObject({ done: 1 });
    expect(model.calls).toHaveLength(1);
    expect(model.calls[0]!.user).toContain('Context after: It ships in March');
    expect(verdicts).toEqual([
      { item_type: 'takeaway', item_id: 12, video_id: 'aaaaaaaaaaa', checker_version: 'ck1', verdict: 'fail', confidence: 1, reasons: ['number 699 is not in the cited text'] },
      { item_type: 'takeaway', item_id: 11, video_id: 'aaaaaaaaaaa', checker_version: 'ck1', verdict: 'pass', confidence: 0.92, reasons: ['Price and name match.'] },
    ]);
    expect(base.runs.has('aaaaaaaaaaa|ck1:takeaways:tk1')).toBe(true);
  });

  it('names checker runs by checker, kind and draft version', () => {
    expect(checkJob('ck1', 'aaaaaaaaaaa', 'keywords', 'kw1').version).toBe('ck1:keywords:kw1');
  });
});

describe('takeaways evidence-v2 (tk2)', () => {
  it('finds an exact phrase across segment boundaries, ignoring case and punctuation', () => {
    expect(locateEvidence(SEGMENTS, 'Valve says the Steam Deck 2 costs 599 dollars')).toEqual({ from: 2, to: 2 });
    expect(locateEvidence(SEGMENTS, 'costs 599 dollars. It ships in March')).toEqual({ from: 2, to: 3 });
    expect(locateEvidence(SEGMENTS, 'VALVE SAYS THE STEAM DECK 2 costs a lot more')).toEqual({ from: 2, to: 2 });
    expect(locateEvidence(SEGMENTS, 'Nintendo announced a new console today in Tokyo')).toBeNull();
    expect(locateEvidence(SEGMENTS, 'Valve says')).toBeNull();
  });

  it('moves a wrong citation to where the evidence really is, and drops unverifiable ones', () => {
    const value = { takeaways: [
      { text: 'Valve says the Steam Deck 2 costs $599.', evidence: 'the Steam Deck 2 costs 599 dollars', from: 4, to: 4 },
      { text: 'The Steam Deck 2 ships in March in the US and Canada.', evidence: 'It ships in March in the US and Canada', from: 2, to: 3 },
      { text: 'Nintendo announced a new console.', evidence: 'Nintendo announced a new console today', from: 1, to: 1 },
    ] };
    expect(validTakeaways(value, SEGMENTS, 5, true)).toEqual([
      { text: 'Valve says the Steam Deck 2 costs $599.', from: 2, to: 2 },
      { text: 'The Steam Deck 2 ships in March in the US and Canada.', from: 2, to: 3 },
    ]);
  });

  it('drafts with the evidence prompt by default', async () => {
    const h = takeawaysHarness([{ takeaways: [{ text: 'Valve says the Steam Deck 2 costs $599.', evidence: 'Valve says the Steam Deck 2 costs 599 dollars', from: 1, to: 1 }] }], { promptVariant: 'evidence-v2', version: 'tk2' });
    await runTakeaways(h.deps, ['aaaaaaaaaaa']);
    expect(h.model.calls[0]!.system).toContain('evidence: copy 6 to 15 consecutive words');
    expect(h.saved.get('aaaaaaaaaaa|tk2')).toMatchObject([{ segment_from: 1, segment_to: 2, quote: 'Welcome back to the show. Valve says the Steam Deck 2 costs 599 dollars.' }]);
  });
});

describe('checker ck3 and ck4 behaviour', () => {
  function checker(settings: Record<string, unknown>, takeaways: TakeawayItem[]) {
    const base = baseStore('checker', { settings: { version: 'ck3', ...settings } });
    const verdicts: VerdictRow[] = [];
    const store: CheckerStore = {
      ...base.store,
      segments: async () => SEGMENTS,
      video: async () => ({ title: 'Valve Steam Deck 2 review', channel: 'TechLinked' }),
      takeaways: async () => takeaways, keywords: async () => [],
      saveVerdicts: async rows => { verdicts.push(...rows); }, pending: async () => [],
    };
    return { base, verdicts, store };
  }

  it('lets a name from the video title or nearby segments pass the rules, keeping numbers strict', async () => {
    const { verdicts, store } = checker({}, [
      { id: 21, text: 'TechLinked says the Valve handheld ships in March.', quote: SEGMENTS[2]!.text, segment_from: 3, segment_to: 3 },
      { id: 22, text: 'Valve says it ships in March for $499.', quote: SEGMENTS[2]!.text, segment_from: 3, segment_to: 3 },
    ]);
    const model = fakeModel([{ results: [{ id: 1, verdict: 'supported', confidence: 0.8, reason: 'ok' }] }]);
    await runChecks({ store, apiKey: 'k', now: () => NOW, callJson: model.fn }, [{ videoId: 'aaaaaaaaaaa', kind: 'takeaways', version: 'tk2' }]);
    expect(verdicts.find(v => v.item_id === 21)?.verdict).toBe('pass');
    expect(verdicts.find(v => v.item_id === 22)).toMatchObject({ verdict: 'fail', reasons: expect.arrayContaining(['number 499 is not in the cited text']) });
  });

  it('ck4: sends names the video gives elsewhere to the AI check with where they appear; fails names it never gives', async () => {
    const { verdicts, store } = checker({ version: 'ck4' }, [
      { id: 31, text: 'Valve says the Steam Deck 2 is sponsored by a VPN.', quote: SEGMENTS[3]!.text, segment_from: 4, segment_to: 4 },
      { id: 32, text: 'The console from Nintendo ships in March.', quote: SEGMENTS[2]!.text, segment_from: 3, segment_to: 3 },
    ]);
    const model = fakeModel([{ results: [{ id: 1, verdict: 'supported', confidence: 0.9, reason: 'ok' }] }]);
    await runChecks({ store, apiKey: 'k', now: () => NOW, callJson: model.fn }, [{ videoId: 'aaaaaaaaaaa', kind: 'takeaways', version: 'tk2' }]);
    expect(model.calls[0]!.user).toContain('Video: Valve Steam Deck 2 review (channel: TechLinked)');
    expect(model.calls[0]!.system).toContain('belief, guess, rumour or prediction is stated as a fact');
    expect(verdicts.find(v => v.item_id === 32)).toMatchObject({ verdict: 'fail', reasons: ['name "Nintendo" is not in the video'] });
    expect(verdicts.find(v => v.item_id === 31)?.verdict).toBe('pass');
  });

  it('skips draft versions outside onlyDraftVersions without calling a model', async () => {
    const { base, store } = checker({ onlyDraftVersions: ['tk2'] }, []);
    const model = fakeModel([]);
    await runChecks({ store, apiKey: 'k', now: () => NOW, callJson: model.fn }, [{ videoId: 'aaaaaaaaaaa', kind: 'takeaways', version: 'tk1' }]);
    expect(model.calls).toHaveLength(0);
    expect(base.runs.get('aaaaaaaaaaa|ck3:takeaways:tk1')).toMatchObject({ status: 'skipped' });
  });
});

describe('checker ck5: how likely each item is accurate', () => {
  it('keeps ck1 to ck4 prompts and mapping, and asks ck5 on for the chance the item is right', () => {
    expect(accuracyScale('ck4')).toBe(false);
    expect(accuracyScale('ck5')).toBe(true);
    expect(accuracyScale('ck12')).toBe(true);
    expect(checkSystem('takeaways', 'ck4')).toBe(takeawayCheckSystem);
    expect(checkSystem('keywords', 'ck4')).toBe(keywordCheckSystem);
    expect(takeawayCheckSystem).toContain('confidence is a number from 0 to 1 for your verdict.');
    for (const kind of ['takeaways', 'keywords'] as const) {
      expect(checkSystem(kind, 'ck5')).toContain('how likely the item is accurate to the supplied text. It is not how sure you are of your verdict.');
      expect(checkSystem(kind, 'ck5')).not.toContain('for your verdict.');
    }
  });

  it('publishes at 0.5 or more, sends only items below 0.5 to the owner, and always fails unsupported ones', () => {
    const answer = { results: [
      { id: 1, verdict: 'supported', confidence: 0.9, reason: 'ok' },
      { id: 2, verdict: 'uncertain', confidence: 0.7, reason: 'garbled name, meaning clear' },
      { id: 3, verdict: 'uncertain', confidence: 0.3, reason: 'price may be garbled' },
      { id: 4, verdict: 'unsupported', confidence: 0.6, reason: 'hedge dropped' },
      { id: 5, verdict: 'supported', confidence: 0.4, reason: 'weak' },
    ] };
    expect(mapVerdicts(answer, 6, 0.5, true).map(v => v.verdict)).toEqual(['pass', 'pass', 'borderline', 'fail', 'borderline', 'borderline']);
    // ck4 sends every uncertain item to the owner, however likely it is to be right.
    expect(mapVerdicts(answer, 6, 0.5).map(v => v.verdict)).toEqual(['pass', 'borderline', 'borderline', 'fail', 'borderline', 'borderline']);
  });

  it('shows keyword checks the passage that names the keyword, not the first 400 characters', async () => {
    const long: Segment[] = [
      { i: 1, start: 0, text: `${'Intro chatter about the weather and the week. '.repeat(12)}Then Boston Materials sent us the LMZ 1200 pad.` },
      { i: 2, start: 9, text: 'It melts at 30 degrees.' },
    ];
    const item: KeywordItem = { id: 7, name: 'Boston Materials', kind: 'organization', segments: [2, 1] };
    expect(keywordPrompt([item], long)).not.toContain('Boston Materials sent');
    const focused = keywordPassages(item, long);
    expect(focused[0]).toMatch(/^Segment 1: ….*Boston Materials sent us the LMZ 1200 pad\.$/);
    expect(focused[1]).toBe('Segment 2: It melts at 30 degrees.');

    const base = baseStore('checker', { settings: { version: 'ck5' } });
    const verdicts: VerdictRow[] = [];
    const store: CheckerStore = {
      ...base.store, segments: async () => long, video: async () => ({ title: '', channel: null }),
      takeaways: async () => [], keywords: async () => [item],
      saveVerdicts: async rows => { verdicts.push(...rows); }, pending: async () => [],
    };
    const model = fakeModel([{ results: [{ id: 1, verdict: 'uncertain', confidence: 0.65, reason: 'named, brief' }] }]);
    await runChecks({ store, apiKey: 'k', now: () => NOW, callJson: model.fn }, [{ videoId: 'aaaaaaaaaaa', kind: 'keywords', version: 'kw1' }]);
    expect(model.calls[0]!.user).toContain('Boston Materials sent us');
    expect(model.calls[0]!.system).toContain('how likely the item is accurate');
    expect(verdicts).toEqual([{ item_type: 'keyword', item_id: 7, video_id: 'aaaaaaaaaaa', checker_version: 'ck5', verdict: 'pass', confidence: 0.65, reasons: ['named, brief'] }]);
  });
});

describe('takeaways evidence-v3 (tk3)', () => {
  it('asks for a few more drafts than it keeps, with the hedge and speaker rules', async () => {
    const h = takeawaysHarness([{ takeaways: [] }], { promptVariant: 'evidence-v3', version: 'tk3', maxTakeaways: 5 });
    await runTakeaways(h.deps, ['aaaaaaaaaaa']);
    const call = h.model.calls[0]!;
    expect(call.system).toContain('Return up to 7 takeaways');
    expect(call.system).toContain('Keep the speaker\'s certainty. If they say "I think"');
    expect(call.system).toContain('Name a person only when the transcript or the title shows');
    expect((call.schema as any).properties.takeaways.maxItems).toBe(7);
  });

  it('widens a citation to the neighbouring segment that holds a number, and drops drafts that break a rule', () => {
    const drops: Record<string, number> = {};
    const kept = applyRules([
      { text: 'Valve says the Steam Deck 2 costs $599 and ships in March.', from: 3, to: 3 },
      { text: 'Valve says the Steam Deck 2 costs $499.', from: 2, to: 2 },
      { text: 'The console from Nintendo ships in March.', from: 3, to: 3 },
      { text: 'The Steam Deck 2 ships in March in the US and Canada.', from: 3, to: 3 },
    ], SEGMENTS, 'Steam Deck 2 news', drops);
    expect(kept).toEqual([
      { text: 'Valve says the Steam Deck 2 costs $599 and ships in March.', from: 2, to: 3 },
      { text: 'The Steam Deck 2 ships in March in the US and Canada.', from: 3, to: 3 },
    ]);
    expect(drops).toEqual({ 'breaks a rule': 2 });
  });

  it('keeps up to maxTakeaways after the rules and notes why drafts were dropped', async () => {
    const h = takeawaysHarness([{ takeaways: [
      { text: 'Valve says the Steam Deck 2 costs $599.', evidence: 'Valve says the Steam Deck 2 costs 599 dollars', from: 2, to: 2 },
      { text: 'Valve says the Steam Deck 2 costs $899.', evidence: 'Valve says the Steam Deck 2 costs 599 dollars', from: 2, to: 2 },
      { text: 'It ships in March in the US and Canada.', evidence: 'It ships in March in the US and Canada', from: 3, to: 3 },
      { text: 'Nothing like this was said in the video.', evidence: 'nothing like this was said in the video at all', from: 1, to: 1 },
    ] }], { promptVariant: 'evidence-v3', version: 'tk3', maxTakeaways: 1 });
    await runTakeaways(h.deps, ['aaaaaaaaaaa']);
    expect(h.saved.get('aaaaaaaaaaa|tk3')).toMatchObject([{ position: 1, text: 'Valve says the Steam Deck 2 costs $599.', segment_from: 2, segment_to: 2 }]);
    expect(h.runs.get('aaaaaaaaaaa|tk3')).toMatchObject({ status: 'done' });
  });
});

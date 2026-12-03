import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { generateAutomaticContent, type AutomaticContentClaim } from '../netlify/functions/_shared/automatic-content';
import { AnalysisError, type GenerationResult } from '../netlify/functions/_shared/content-analysis-model';
import type { KeywordLearningInput } from '../netlify/functions/_shared/keyword-learning';
import { parseKeywordLearningInput } from '../netlify/functions/_shared/keyword-learning';
import { VIDEO_KEYWORD_BATCH_PLAN } from '../netlify/functions/_shared/automatic-video-keywords';
import { VIDEO_CALL_PREFIX } from '../netlify/functions/_shared/content-analysis-runtime';
import type { SourceUpdate } from '../src/lib/types';

type Video = {
  video: string; user_id: string; update_id: string; content_hash: string; content: string; metadata: SourceUpdate;
  tasks: { task: string; calls: { actual: number | null; observed: number | null }[] }[];
};
type RequestRecord = {
  payload: { originalKey: string; request: KeywordLearningInput['request'] };
  error: string | null; completed: boolean;
  result?: { value: any; actualUsd: number; usage?: { outputTokens: number } };
};
type ReceiptTask = {
  video: string; task: string; state: string; native: boolean;
  requests: RequestRecord[]; reviews: { proposal: { label?: string } }[];
};

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const usd = (n: number) => Number(n.toFixed(4));
const args = process.argv.slice(2);
assert(args.length === 2, 'Pass the private seven-video archive manifest and catch-up receipt');
const archived = readFileSync(args[0], 'utf8');
const videos: Video[] = JSON.parse(archived);
const { tasks }: { tasks: ReceiptTask[] } = JSON.parse(readFileSync(args[1], 'utf8'));
assert.equal(videos.length, 7);
assert.equal(new Set(videos.map(video => video.video)).size, 7);
globalThis.fetch = () => { throw new Error('Pilot replay uses saved receipts only'); };

function kind(request: KeywordLearningInput['request'], key: string) {
  if (key.startsWith(VIDEO_CALL_PREFIX + 'keywords:')) return request.role === 'checker' ? 'keywordCheck' : 'keywordDraft';
  if (key.startsWith(VIDEO_CALL_PREFIX + 'recap:veto:')) return 'veto';
  return request.role === 'checker' ? 'takeawayCheck' : 'takeawayDraft';
}
const requestBytes = (request: KeywordLearningInput['request']) => Buffer.byteLength(
  request.system + request.prompt + JSON.stringify(request.schema), 'utf8');
const samples = tasks.flatMap(task => task.requests).filter(row => row.completed && row.result?.usage &&
  Number.isFinite(row.result?.actualUsd) && row.payload?.originalKey);
const percentile = (values: number[], p: number) => {
  assert(values.length > 0);
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * p) - 1];
};
function projection(input: KeywordLearningInput) {
  const category = kind(input.request, input.originalKey!);
  const rates = input.request.role === 'checker' ? [2, 10] : [.12, .5];
  const use = samples.filter(row => kind(row.payload.request, row.payload.originalKey) === category);
  const size = requestBytes(input.request);
  const inputOffset = percentile(use.map(row => Math.max(0,
    row.result!.actualUsd - row.result!.usage!.outputTokens * rates[1] / 1e6
    - requestBytes(row.payload.request) * rates[0] / (3.5 * 1e6))), .75);
  const output = Math.min(input.request.maxOutputTokens, percentile(use.map(row => row.result!.usage!.outputTokens), .75));
  return inputOffset + size * rates[0] / (3.5 * 1e6) + output * rates[1] / 1e6;
}

function savedKeywords(video: Video) {
  const row = tasks.find(task => task.video === video.video && task.task === 'keywords' && task.native);
  const labels = row?.state === 'review' ? row.reviews.flatMap(review => review.proposal.label ?? []) : [];
  const extractions = new Map<string, unknown>();
  const decisions = new Map<string, number[]>();
  for (const receipt of row?.requests ?? []) {
    if (!receipt.completed || receipt.error || !receipt.result?.value) continue;
    const request = receipt.payload.request;
    if (request.role === 'extractor') {
      extractions.set(receipt.payload.originalKey, receipt.result.value);
      continue;
    }
    const { candidates } = JSON.parse(request.prompt.slice(request.prompt.lastIndexOf('\n') + 1));
    for (const [index, category, disposition] of receipt.result.value.verdicts) {
      const { name } = candidates[index];
      const previous = decisions.get(name);
      // Preserve unanimity and keep disagreements in review.
      decisions.set(name, previous && previous[1] !== disposition ? [category, 1] : [category, disposition]);
    }
  }
  return { labels, extractions, decisions };
}

function quoteShapes(window: string, limit: number) {
  const quotes: string[] = [];
  for (const { segment } of new Intl.Segmenter('en', { granularity: 'sentence' }).segment(window)) {
    const quote = segment.trim();
    if (quote.length < 25 || quote.length > 230 || /[?？؟\u0000\uD800-\uDFFF]/u.test(quote)
      || quote.split(/\s+/u).length > 32 || window.indexOf(quote) !== window.lastIndexOf(quote)) continue;
    quotes.push(quote);
    if (quotes.length === limit) break;
  }
  return quotes;
}

async function replay(video: Video, task: 'keywords' | 'recap', focused: boolean) {
  const saved = savedKeywords(video);
  const record = { ...video.metadata, content: video.content };
  const claim: AutomaticContentClaim = { record, leaseToken: 'offline',
    task: { id: 'offline', update_id: video.update_id, user_id: video.user_id, content_hash: video.content_hash, task,
      session_id: '12345678-1234-4234-8234-123456789012' } };
  const charges: { role: string; cost: number }[] = [];
  const mock = async (input: KeywordLearningInput): Promise<GenerationResult> => {
    parseKeywordLearningInput(input);
    const key = input.originalKey!;
    const rate = projection(input);
    charges.push({ role: kind(input.request, key), cost: rate });
    const success = (value: unknown) => ({ value, providerId: 'offline-replay', actualUsd: 0, observedUsd: 0 });
    const request = input.request;
    if (task === 'keywords') {
      if (request.role === 'extractor') {
        const prior = saved.extractions.get(key.replace(VIDEO_KEYWORD_BATCH_PLAN, 'keywords:'));
        if (prior) return success(prior);
        const text = request.prompt.split('\nTRANSCRIPT DATA\n').at(-1)!;
        const names = [...new Set(text.match(/\b[A-Z][A-Za-z0-9+-]{4,24}\b/gu) ?? [])].slice(0, 30);
        return success({ names, uncertainNames: [] });
      }
      const { candidates } = JSON.parse(request.prompt.slice(request.prompt.lastIndexOf('\n') + 1));
      const verdicts = candidates.map(({ candidateIndex, name }: { candidateIndex: number; name: string }) =>
        [candidateIndex, ...(saved.decisions.get(name) ?? [0, saved.labels.length ? 2 : 0])]);
      return success({ readComplete: true, verdicts, missingNames: [] });
    }
    const prompt = JSON.parse(request.prompt);
    if (prompt.task === 'recap_select_spans') return success({ readComplete: true,
      spans: quoteShapes(prompt.content, (request.schema as any).properties.spans.maxItems) });
    if (prompt.task === 'recap_write_takeaways') return success({ readComplete: true,
      highlights: prompt.spans.map((text: string, spanIndex: number) => ({ text, spanIndex })) });
    if (prompt.task === 'recap_veto') return success({ readComplete: true, sourceHash: input.sourceHash,
      clear: prompt.findings.map(() => true) });
    assert.equal(prompt.task, 'recap_check');
    return success({ readComplete: true, sourceHash: input.sourceHash,
      verdicts: prompt.findings.map(({ index, text, evidenceSpan }: { index: number; text: string; evidenceSpan: { quoteHash: string } }) =>
        ({ index, quoteHash: evidenceSpan.quoteHash, status: 'entailed', wholeClaimSupported: true, contextConflict: false,
          reason: 'Shape-only replay verdict.', atoms: [{ start: 0, end: text.length, text, status: 'entailed',
            supportBasis: 'quote', supportingSpans: [] }] })) });
  };
  const summarize = (count: number, labels: string[], error?: string) => ({
    count, labels, error, calls: charges.length, usd: usd(charges.reduce((sum, item) => sum + item.cost, 0)),
  });
  try {
    const result = await generateAutomaticContent(claim, mock, undefined,
      { combinedVideoKeywords: focused, videoBudget: async () => ({ maximumUsd: .30, maximumCalls: 100, focused }) });
    const labels = result.proposals?.map(item => item.label) ?? [];
    assert(labels.every(label => video.content.includes(label)));
    return summarize(result.proposal?.highlights.length ?? labels.length, labels);
  } catch (error) {
    if (!(error instanceof AnalysisError)) throw error;
    return summarize(0, [], error.code);
  }
}

const results = [];
for (const video of videos) {
  assert.equal(sha(video.content), video.content_hash);
  const [recapBefore, keywordsBefore, recapAfter, keywordsAfter] = await Promise.all([
    replay(video, 'recap', false), replay(video, 'keywords', false),
    replay(video, 'recap', true), replay(video, 'keywords', true),
  ]);
  const { labels } = savedKeywords(video);
  assert(labels.every(label => video.content.includes(label)));
  const sharedLabels = labels.filter(label => keywordsAfter.labels.includes(label)).length;
  const liveUsd = video.tasks.flatMap(task => task.calls)
    .reduce((sum, call) => sum + (call.actual === null ? 0 : Math.max(call.actual, call.observed ?? 0)), 0);
  results.push({ video: video.video, liveUsd: usd(liveUsd), before: { recap: recapBefore, keywords: keywordsBefore },
    after: { recap: recapAfter, keywords: keywordsAfter, usd: usd(recapAfter.usd + keywordsAfter.usd) },
    archivedLabels: labels.length, sharedLabels,
    absent: labels.filter(label => !keywordsAfter.labels.includes(label)) });
}
console.log(JSON.stringify({ cohortSha256: sha(archived), archivedLabels: results.reduce((sum, row) => sum + row.archivedLabels, 0),
  sharedLabels: results.reduce((sum, row) => sum + row.sharedLabels, 0), results }, null, 2));

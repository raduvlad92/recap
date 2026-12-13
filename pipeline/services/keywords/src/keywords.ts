import { sourceVersion } from '../../../shared/instagram-media';
import { postEvidenceRule, sourcePrompt, evidenceLabel } from '../../../shared/post-prompts';
import { modelSettings, runJobs, type AnalysisStore, type JobContext, type JobOutcome } from '../../../shared/analysis';
import { keywordRuleProblems } from '../../../shared/grounding';
import { estimateCallUsd, OpenRouterError, type callJson, type JsonResult } from '../../../shared/openrouter';
import { numberSetting, stringSetting } from '../../../shared/service';
import { renderSegments, splitParts } from '../../../shared/segments';
import { VERSION, type PipelineMessage, type Segment, type Source } from '../../../shared/types';

export const KINDS = ['person', 'organization', 'product', 'place', 'topic', 'other'] as const;
export type Kind = typeof KINDS[number];
export interface KeywordRow { video_id: string; version: string; name: string; kind: Kind; relevance: number; segments: number[] }

export interface KeywordsStore extends AnalysisStore {
  source(videoId: string): Promise<Source | null>;
  replaceKeywords(videoId: string, version: string, rows: KeywordRow[]): Promise<void>;
  pending(version: string, limit: number, now: Date): Promise<string[]>;
}

export interface KeywordsDeps {
  store: KeywordsStore;
  apiKey: string;
  send: (messages: PipelineMessage[]) => Promise<void>;
  now: () => Date;
  callJson?: typeof callJson;
}

export const keywordsSystem = `You index tech videos. You get a video's title and its transcript split into numbered segments like "[12] text".

List up to 30 keywords: people, companies or organizations, products, places, and short topic phrases of two to four words that the video substantively discusses.

Rules:
- Write each name exactly as it appears in the transcript.
- Skip passing mentions, the channel's own hosts and sponsors, unless they are the subject of a story.
- kind is one of person, organization, product, place, topic, other.
- relevance is a number from 0 to 1: how central the keyword is to this video.
- segments lists up to 10 segment numbers where it is discussed.`;

export const keywordsSchema = {
  type: 'object', additionalProperties: false, required: ['keywords'],
  properties: {
    keywords: {
      type: 'array', maxItems: 30,
      items: {
        type: 'object', additionalProperties: false, required: ['name', 'kind', 'relevance', 'segments'],
        properties: {
          name: { type: 'string' }, kind: { type: 'string', enum: [...KINDS] }, relevance: { type: 'number' },
          segments: { type: 'array', items: { type: 'integer' } },
        },
      },
    },
  },
};

/** Keep keywords that appear verbatim in a cited segment; merge duplicates; rank by relevance. */
export function cleanKeywords(values: unknown[], segments: readonly Segment[], max: number): Array<Omit<KeywordRow, 'video_id' | 'version'>> {
  const merged = new Map<string, Omit<KeywordRow, 'video_id' | 'version'>>();
  for (const value of values) {
    const list = (value as { keywords?: unknown })?.keywords;
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const item = raw as { name?: unknown; kind?: unknown; relevance?: unknown; segments?: unknown };
      const name = typeof item?.name === 'string' ? item.name.replace(/\s+/g, ' ').trim() : '';
      const kind = KINDS.find(k => k === item?.kind) ?? 'other';
      const cited = Array.isArray(item?.segments)
        ? [...new Set(item.segments.map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= segments.length))].slice(0, 20) : [];
      if (!name || name.length > 120 || !cited.length) continue;
      if (keywordRuleProblems(name, cited.map(n => segments[n - 1]!.text)).length) continue;
      const relevance = Math.min(1, Math.max(0, Number.isFinite(Number(item.relevance)) ? Number(item.relevance) : 0));
      const key = name.toLowerCase();
      const existing = merged.get(key);
      if (existing) {
        existing.relevance = Math.max(existing.relevance, relevance);
        existing.segments = [...new Set([...existing.segments, ...cited])].sort((a, b) => a - b).slice(0, 20);
      } else {
        merged.set(key, { name, kind, relevance, segments: cited.sort((a, b) => a - b) });
      }
    }
  }
  return [...merged.values()].sort((a, b) => b.relevance - a.relevance || a.name.localeCompare(b.name)).slice(0, max);
}

export async function extractKeywords(source: Source, videoId: string, version: string, context: JobContext, deps: KeywordsDeps): Promise<JobOutcome> {
  // The model's hidden reasoning counts against the output limit (about 1,200 tokens on l8qxFcaLSM4, 13 December),
  // so 2,500 left too little room for a dense video's keywords. Only the tokens actually produced are charged.
  const settings = modelSettings(context.service, { model: 'anthropic/claude-haiku-5.5', input: 0.1, output: 0.5, maxTokens: 6000 });
  const max = numberSetting(context.service, 'maxKeywords', 15, 1, 30);
  const parts = splitParts(source.segments, settings.maxCharsPerCall);
  const system = sourcePrompt(keywordsSystem, videoId) + postEvidenceRule(videoId);
  const user = (part: readonly Segment[]) => `Title: ${source.title}\n\n${evidenceLabel(videoId)} segments:\n${renderSegments(part)}`;
  const cost = (part: readonly Segment[]) => estimateCallUsd(system.length + user(part).length, settings.maxTokens, settings.inputUsdPerMillion, settings.outputUsdPerMillion);
  await context.ensureBudget(parts.reduce((usd, part) => usd + cost(part), 0));
  let calls = 0;
  /** If a part still hits the output limit, its two halves are asked separately, once, and the answers merged. */
  const ask = async (part: Segment[], split: boolean): Promise<Array<JsonResult<unknown>>> => {
    calls++;
    try {
      return [await context.call<unknown>({
        model: settings.model, system, user: user(part), schemaName: 'keywords', schema: keywordsSchema,
        maxTokens: settings.maxTokens, ...(settings.reasoningEffort ? { reasoningEffort: settings.reasoningEffort } : {}),
      }, cost(part))];
    } catch (error) {
      if (!split || !(error instanceof OpenRouterError && error.code === 'length') || part.length < 2) throw error;
      const halves = [part.slice(0, Math.ceil(part.length / 2)), part.slice(Math.ceil(part.length / 2))];
      await context.ensureBudget(halves.reduce((usd, half) => usd + cost(half), 0));
      return (await Promise.all(halves.map(half => ask(half, false)))).flat();
    }
  };
  const answers = (await Promise.all(parts.map(part => ask(part, true)))).flat();
  const rows = cleanKeywords(answers.map(a => a.value), source.segments, max).map(k => ({ ...k, video_id: videoId, version }));
  await deps.store.replaceKeywords(videoId, version, rows);
  return {
    model: answers[0]?.model ?? settings.model,
    note: `${rows.length} keywords from ${parts.length} part(s) in ${calls} call(s)`,
    after: rows.length ? () => deps.send([{ v: 1, type: 'drafts.ready', videoId, kind: 'keywords', version }]) : undefined,
  };
}

export async function runKeywords(deps: KeywordsDeps, videoIds: string[]) {
  const service = await deps.store.service();
  const version = stringSetting(service, 'version', 'kw1', VERSION);
  const sources = new Map<string, Source>();
  return runJobs({
    name: 'keywords', store: deps.store, apiKey: deps.apiKey, now: deps.now,
    ...(deps.callJson ? { callJson: deps.callJson } : {}),
    jobs: videoIds.map(videoId => ({ videoId, version: sourceVersion(version, videoId) })),
    ready: async job => {
      const source = await deps.store.source(job.videoId);
      if (source) sources.set(job.videoId, source);
      return source !== null;
    },
    work: (job, context) => extractKeywords(sources.get(job.videoId)!, job.videoId, job.version, context, deps),
  });
}

export async function sweepKeywords(deps: KeywordsDeps) {
  const service = await deps.store.service();
  if (!service.enabled) return { skipped: 'disabled' as const };
  const version = stringSetting(service, 'version', 'kw1', VERSION);
  return runKeywords(deps, await deps.store.pending(version, 10, deps.now()));
}

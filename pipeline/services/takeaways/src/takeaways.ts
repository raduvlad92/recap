import { modelSettings, runJobs, type AnalysisStore, type JobContext, type JobOutcome } from '../../../shared/analysis';
import { estimateCallUsd, type callJson } from '../../../shared/openrouter';
import { numberSetting, stringSetting } from '../../../shared/service';
import { quoteFor, renderSegments } from '../../../shared/segments';
import { VERSION, type PipelineMessage, type Segment } from '../../../shared/types';

export interface Source { title: string; segments: Segment[] }
export interface TakeawayRow {
  video_id: string; version: string; position: number; text: string;
  segment_from: number; segment_to: number; quote: string; start_seconds: number;
}

export interface TakeawaysStore extends AnalysisStore {
  /** Title and segments of a ready transcript, or null. */
  source(videoId: string): Promise<Source | null>;
  replaceTakeaways(videoId: string, version: string, rows: TakeawayRow[]): Promise<void>;
  pending(version: string, limit: number, now: Date): Promise<string[]>;
}

export interface TakeawaysDeps {
  store: TakeawaysStore;
  apiKey: string;
  send: (messages: PipelineMessage[]) => Promise<void>;
  now: () => Date;
  callJson?: typeof callJson;
}

export const takeawaysSystem = (max: number) => `You write takeaways for busy readers of tech videos. You get a video's title and its transcript split into numbered segments like "[12] text".

Return up to ${max} takeaways, ranked by how useful they are to a reader who will not watch the video.

Rules:
- Each takeaway is one self-contained fact, announcement, decision, finding, recommendation or conclusion from the video, in plain English, at most 240 characters.
- Cover the whole video, not only the beginning.
- Use only what the cited segments say. Never add facts, numbers, names, dates or context from anywhere else, even if you know them.
- Keep every number with its exact unit, currency and qualifier, such as "up to", "about", "at least" or "per month".
- Write names of people, companies and products exactly as they appear in the transcript.
- Attribute opinions, claims, rumours and predictions to whoever made them, for example "Linus says" or "AMD claims".
- Cite the smallest contiguous range of segments that fully supports the takeaway: "from" is the first segment number and "to" the last, at most 8 segments apart.
- Skip sponsor messages, ads, merch plugs, intros, outros, requests to like or subscribe, jokes, and questions that are not answered.
- No duplicates. Fewer strong takeaways are better than weak or uncertain ones.`;

/** Prompt variant 'evidence-v2' (tk2): one fact per takeaway, plus a short exact phrase that code uses to fix the citation. */
export const evidenceSystem = (max: number) => `You write takeaways for busy readers of tech videos. You get a video's title and its transcript split into numbered segments like "[12] text".

Return up to ${max} takeaways, ranked by how useful they are to a reader who will not watch the video.

Rules:
- Each takeaway states one fact, announcement, decision, finding or recommendation from the video, in plain English, at most 200 characters. Do not combine several stories in one takeaway.
- Cover the whole video, not only the beginning.
- Use only what the transcript says. Never add facts, numbers, names, dates or context from anywhere else, even if you know them.
- Keep every number with its exact unit, currency and qualifier, such as "up to", "about", "at least" or "per month".
- Write names of people, companies and products exactly as they appear in the transcript.
- Attribute opinions, claims, rumours and predictions to whoever made them, for example "Linus says" or "AMD claims".
- evidence: copy 6 to 15 consecutive words exactly as they appear in the transcript, from the sentence where the main fact is said. Do not fix, reorder or shorten the words.
- from and to: the first and last segment numbers that together state everything in the takeaway, at most 8 segments apart.
- Skip sponsor messages, ads, merch plugs, intros, outros, requests to like or subscribe, jokes, and questions that are not answered.
- No duplicates. Fewer strong takeaways are better than weak or uncertain ones.`;

export const evidenceSchema = (max: number) => ({
  type: 'object', additionalProperties: false, required: ['takeaways'],
  properties: {
    takeaways: {
      type: 'array', maxItems: max,
      items: {
        type: 'object', additionalProperties: false, required: ['text', 'evidence', 'from', 'to'],
        properties: { text: { type: 'string' }, evidence: { type: 'string' }, from: { type: 'integer' }, to: { type: 'integer' } },
      },
    },
  },
});

const normWords = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Find an exact phrase in the transcript (ignoring case and punctuation) and
 * return the segments it spans. Tolerates a changed ending by retrying with
 * the first six words. */
export function locateEvidence(segments: readonly Segment[], evidence: string): { from: number; to: number } | null {
  const needle = normWords(evidence);
  if (needle.split(' ').length < 4) return null;
  let full = '';
  const starts: number[] = [];
  for (const segment of segments) { starts.push(full.length); full += normWords(segment.text) + ' '; }
  let at = full.indexOf(needle), length = needle.length;
  if (at < 0) {
    const head = needle.split(' ').slice(0, 6).join(' ');
    if (head.split(' ').length < 6) return null;
    at = full.indexOf(head); length = head.length;
    if (at < 0) return null;
  }
  const segmentAt = (offset: number) => { let i = 0; while (i + 1 < starts.length && starts[i + 1]! <= offset) i++; return i + 1; };
  return { from: segmentAt(at), to: segmentAt(at + length - 1) };
}

export const takeawaysSchema = (max: number) => ({
  type: 'object', additionalProperties: false, required: ['takeaways'],
  properties: {
    takeaways: {
      type: 'array', maxItems: max,
      items: {
        type: 'object', additionalProperties: false, required: ['text', 'from', 'to'],
        properties: { text: { type: 'string' }, from: { type: 'integer' }, to: { type: 'integer' } },
      },
    },
  },
});

export const selectionSystem = (max: number) => `You choose takeaways for busy readers of tech videos. You get numbered candidate takeaways from different parts of one video, each with the transcript text it cites.

Choose the ${max} most useful, distinct takeaways for a reader who will not watch the video, ranked by usefulness. Prefer concrete news, decisions, findings and numbers over chatter. Return their numbers.`;

export const selectionSchema = (max: number) => ({
  type: 'object', additionalProperties: false, required: ['choices'],
  properties: { choices: { type: 'array', maxItems: max, items: { type: 'integer' } } },
});

export interface Candidate { text: string; from: number; to: number }

/** Keep well-formed takeaways with a valid citation; drop duplicates. With
 * evidence (tk2), the citation is placed where the evidence phrase really is. */
export function validTakeaways(value: unknown, segments: readonly Segment[], max: number, useEvidence = false): Candidate[] {
  const list = (value as { takeaways?: unknown })?.takeaways;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const raw of list) {
    const item = raw as Partial<Candidate>;
    const text = typeof item?.text === 'string' ? item.text.replace(/\s+/g, ' ').trim() : '';
    let from = Number(item?.from), to = Number(item?.to);
    if (text.length < 10 || text.length > 400) continue;
    if (useEvidence) {
      const evidence = (raw as { evidence?: unknown })?.evidence;
      const located = typeof evidence === 'string' ? locateEvidence(segments, evidence) : null;
      if (!located) continue;
      const modelValid = Number.isInteger(from) && Number.isInteger(to) && from >= 1 && to >= from && to <= segments.length;
      // Keep the model's wider range only when it touches the evidence; never trust it alone.
      if (modelValid && from <= located.to + 1 && to >= located.from - 1 && Math.max(to, located.to) - Math.min(from, located.from) <= 7) {
        from = Math.min(from, located.from); to = Math.max(to, located.to);
      } else {
        from = located.from; to = located.to;
      }
    }
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > segments.length || to - from > 7) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ text, from, to });
    if (out.length >= max) break;
  }
  return out;
}

/** Split segments into parts whose rendered text stays under maxChars. */
export function splitParts(segments: readonly Segment[], maxChars: number): Segment[][] {
  const parts: Segment[][] = [];
  let current: Segment[] = [], size = 0;
  for (const segment of segments) {
    const length = String(segment.i).length + segment.text.length + 4;
    if (current.length && size + length > maxChars) { parts.push(current); current = []; size = 0; }
    current.push(segment); size += length;
  }
  if (current.length) parts.push(current);
  return parts;
}

const userPrompt = (title: string, part: readonly Segment[]) => `Title: ${title}\n\nTranscript segments:\n${renderSegments(part)}`;

export async function draftTakeaways(source: Source, videoId: string, version: string, context: JobContext, deps: TakeawaysDeps): Promise<JobOutcome> {
  const settings = modelSettings(context.service, { model: 'anthropic/claude-sonnet-5.5', input: 2, output: 10, maxTokens: 2500 });
  const max = numberSetting(context.service, 'maxTakeaways', 5, 1, 10);
  const useEvidence = stringSetting(context.service, 'promptVariant', 'evidence-v2', /^(cited-v1|evidence-v2)$/) === 'evidence-v2';
  const system = (n: number) => useEvidence ? evidenceSystem(n) : takeawaysSystem(n);
  const schema = (n: number) => useEvidence ? evidenceSchema(n) : takeawaysSchema(n);
  const parts = splitParts(source.segments, settings.maxCharsPerCall);
  const perPart = parts.length > 1 ? Math.min(5, max) : max;
  const callCost = (chars: number, tokens: number) => estimateCallUsd(chars, tokens, settings.inputUsdPerMillion, settings.outputUsdPerMillion);
  const partCosts = parts.map(part => callCost(system(perPart).length + userPrompt(source.title, part).length, settings.maxTokens));
  const selectionCost = parts.length > 1 ? callCost(4_000 + parts.length * perPart * 700, 600) : 0;
  await context.ensureBudget(partCosts.reduce((a, b) => a + b, 0) + selectionCost);

  const answers = await Promise.all(parts.map((part, index) => context.call<unknown>({
    model: settings.model, system: system(perPart), user: userPrompt(source.title, part),
    schemaName: 'takeaways', schema: schema(perPart), maxTokens: settings.maxTokens,
    ...(settings.reasoningEffort ? { reasoningEffort: settings.reasoningEffort } : {}),
  }, partCosts[index]!)));
  let candidates: Candidate[] = [];
  const seen = new Set<string>();
  for (const answer of answers) {
    for (const candidate of validTakeaways(answer.value, source.segments, perPart, useEvidence)) {
      if (seen.has(candidate.text.toLowerCase())) continue;
      seen.add(candidate.text.toLowerCase());
      candidates.push(candidate);
    }
  }
  if (parts.length > 1 && candidates.length > max) {
    const list = candidates.map((c, i) => `${i + 1}. ${c.text}\n   Cited: ${quoteFor(source.segments, c.from, c.to)!.slice(0, 600)}`).join('\n');
    const pick = await context.call<{ choices?: unknown }>({
      model: settings.model, system: selectionSystem(max), user: `Title: ${source.title}\n\nCandidates:\n${list}`,
      schemaName: 'selection', schema: selectionSchema(max), maxTokens: 600,
    }, selectionCost);
    const chosen = Array.isArray(pick.value.choices)
      ? [...new Set(pick.value.choices.map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= candidates.length))] : [];
    candidates = chosen.length ? chosen.map(n => candidates[n - 1]!) : candidates;
  }
  candidates = candidates.slice(0, max);
  const rows: TakeawayRow[] = candidates.map((c, index) => ({
    video_id: videoId, version, position: index + 1, text: c.text, segment_from: c.from, segment_to: c.to,
    quote: quoteFor(source.segments, c.from, c.to)!, start_seconds: source.segments[c.from - 1]!.start,
  }));
  await deps.store.replaceTakeaways(videoId, version, rows);
  return {
    model: answers[0]?.model ?? settings.model,
    note: `${rows.length} takeaways from ${parts.length} part(s)`,
    after: rows.length ? () => deps.send([{ v: 1, type: 'drafts.ready', videoId, kind: 'takeaways', version }]) : undefined,
  };
}

/** Draft takeaways for these videos at the service's current version. */
export async function runTakeaways(deps: TakeawaysDeps, videoIds: string[]) {
  const service = await deps.store.service();
  const version = stringSetting(service, 'version', 'tk1', VERSION);
  const sources = new Map<string, Source>();
  return runJobs({
    name: 'takeaways', store: deps.store, apiKey: deps.apiKey, now: deps.now,
    ...(deps.callJson ? { callJson: deps.callJson } : {}),
    jobs: videoIds.map(videoId => ({ videoId, version })),
    ready: async job => {
      const source = await deps.store.source(job.videoId);
      if (source) sources.set(job.videoId, source);
      return source !== null;
    },
    work: (job, context) => draftTakeaways(sources.get(job.videoId)!, job.videoId, job.version, context, deps),
  });
}

export async function sweepTakeaways(deps: TakeawaysDeps) {
  const service = await deps.store.service();
  if (!service.enabled) return { skipped: 'disabled' as const };
  const version = stringSetting(service, 'version', 'tk1', VERSION);
  return runTakeaways(deps, await deps.store.pending(version, 10, deps.now()));
}

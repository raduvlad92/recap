import { sourceVersion } from '../../../shared/instagram-media';
import { postEvidenceRule, sourcePrompt, evidenceLabel } from '../../../shared/post-prompts';
import { SOCIAL_POST_ID } from '../../../shared/source-ids';
import { modelSettings, runJobs, type AnalysisStore, type JobContext, type JobOutcome } from '../../../shared/analysis';
import { estimateCallUsd, type callJson } from '../../../shared/openrouter';
import { numberSetting, stringSetting } from '../../../shared/service';
import { takeawayRules } from '../../../shared/grounding';
import { quoteFor, renderSegments, splitParts } from '../../../shared/segments';
import { VERSION, type PipelineMessage, type Segment, type Source } from '../../../shared/types';

export { splitParts } from '../../../shared/segments';
export type { Source } from '../../../shared/types';

export interface TakeawayRow {
  video_id: string; version: string; position: number; text: string;
  segment_from: number; segment_to: number; quote: string; start_seconds: number | null;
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

/** Prompt variant 'evidence-v3' (tk3): more drafts, the speaker's hedges kept, speakers named only when the source shows who
 * is talking, and nothing from outside the cited segments. These were the main reasons the checker failed tk2 drafts. */
export const evidenceV3System = (max: number) => `You write takeaways for busy readers of tech videos. You get a video's title and its transcript split into numbered segments like "[12] text".

Return up to ${max} takeaways, ranked by how useful they are to a reader who will not watch the video. Most videos have at least ${Math.min(4, max)} distinct points worth a takeaway; return fewer only when the video really has fewer.

Rules:
- Each takeaway states one fact, announcement, decision, finding, opinion or recommendation from the video, in plain English, at most 200 characters. Do not combine several stories in one takeaway.
- Cover the whole video, not only the beginning.
- Use only what the cited segments say. Never add facts, numbers, names, dates or context from other parts of the video or from anywhere else, even if you know them.
- Keep the speaker's certainty. If they say "I think", "I believe", "probably", "might", "reportedly", "rumoured", "expected" or "designed to", the takeaway says so too, for example "Linus thinks" or "is expected to". Never turn a belief, guess, rumour, plan or prediction into a fact, and never make a claim more general than the speaker did.
- Keep every number with its exact unit, currency and qualifier, such as "up to", "about", "at least" or "per month". Every number must appear in the cited segments.
- Write names of people, companies and products exactly as they appear in the transcript.
- Attribute opinions, claims, rumours and predictions to whoever made them. Name a person only when the transcript or the title shows that this person is the one speaking or being quoted; otherwise write "the host", "the reviewer" or "one host".
- evidence: copy 6 to 15 consecutive words exactly as they appear in the transcript, from the sentence where the main fact is said. Do not fix, reorder or shorten the words.
- from and to: the first and last segment numbers that together state everything in the takeaway, at most 8 segments apart.
- Skip sponsor messages, ads, merch plugs, intros, outros, requests to like or subscribe, jokes, and questions that are not answered.
- No duplicates.`;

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

/** Why drafts were dropped, counted per reason, for the job note. */
export type Drops = Record<string, number>;

/** Apply the checker's rules while drafting (tk3). A number or currency missing from the cited
 * segments is often in the neighbouring one, so the citation is widened by one segment when that
 * fixes it. Drafts that still break a rule are dropped, because the checker would fail them anyway. */
export function applyRules(candidates: readonly Candidate[], segments: readonly Segment[], title: string, drops: Drops): Candidate[] {
  const text = (n: number) => segments[n - 1]?.text ?? '';
  const problems = (c: Candidate, from: number, to: number) => takeawayRules(c.text, quoteFor(segments, from, to) ?? '',
    [from - 2, from - 1, to + 1, to + 2].map(text).concat(title).join(' '), segments).problems;
  const out: Candidate[] = [];
  for (const c of candidates) {
    const ranges: Array<[number, number]> = [[c.from, c.to], [c.from - 1, c.to], [c.from, c.to + 1], [c.from - 1, c.to + 1]];
    const fixed = ranges.find(([from, to]) => from >= 1 && to <= segments.length && to - from <= 7 && problems(c, from, to).length === 0);
    if (fixed) out.push({ ...c, from: fixed[0], to: fixed[1] });
    else drops['breaks a rule'] = (drops['breaks a rule'] ?? 0) + 1;
  }
  return out;
}

const dropNote = (drops: Drops) => Object.entries(drops).map(([reason, n]) => `${n} ${reason}`).join(', ');

/** Keep well-formed takeaways with a valid citation; drop duplicates. With
 * evidence (tk2), the citation is placed where the evidence phrase really is. */
export function validTakeaways(value: unknown, segments: readonly Segment[], max: number, useEvidence = false, drops?: Drops): Candidate[] {
  const list = (value as { takeaways?: unknown })?.takeaways;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: Candidate[] = [];
  const drop = (reason: string) => { if (drops) drops[reason] = (drops[reason] ?? 0) + 1; };
  for (const raw of list) {
    const item = raw as Partial<Candidate>;
    const text = typeof item?.text === 'string' ? item.text.replace(/\s+/g, ' ').trim() : '';
    let from = Number(item?.from), to = Number(item?.to);
    if (text.length < 10 || text.length > 400) { drop('length'); continue; }
    if (useEvidence) {
      const evidence = (raw as { evidence?: unknown })?.evidence;
      const located = typeof evidence === 'string' ? locateEvidence(segments, evidence) : null;
      if (!located) { drop('evidence not found'); continue; }
      const modelValid = Number.isInteger(from) && Number.isInteger(to) && from >= 1 && to >= from && to <= segments.length;
      // Keep the model's wider range only when it touches the evidence; never trust it alone.
      if (modelValid && from <= located.to + 1 && to >= located.from - 1 && Math.max(to, located.to) - Math.min(from, located.from) <= 7) {
        from = Math.min(from, located.from); to = Math.max(to, located.to);
      } else {
        from = located.from; to = located.to;
      }
    }
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > segments.length || to - from > 7) { drop('bad citation'); continue; }
    const key = text.toLowerCase();
    if (seen.has(key)) { drop('duplicate'); continue; }
    seen.add(key);
    out.push({ text, from, to });
    if (out.length >= max) break;
  }
  return out;
}

export async function draftTakeaways(source: Source, videoId: string, version: string, context: JobContext, deps: TakeawaysDeps): Promise<JobOutcome> {
  const settings = modelSettings(context.service, { model: 'anthropic/claude-sonnet-5.5', input: 2, output: 10, maxTokens: 2500 });
  const max = numberSetting(context.service, 'maxTakeaways', 5, 1, 10);
  const variant = stringSetting(context.service, 'promptVariant', 'evidence-v2', /^(cited-v1|evidence-v2|evidence-v3)$/);
  const useEvidence = variant !== 'cited-v1';
  const v3 = variant === 'evidence-v3';
  // tk3 asks for a few more drafts than it keeps, and drops the ones the checker's rules would fail.
  const drafts = v3 ? numberSetting(context.service, 'maxDrafts', Math.min(10, max + 2), max, 10) : max;
  const post = SOCIAL_POST_ID.test(videoId);
  const system = (n: number) => sourcePrompt(v3 ? evidenceV3System(n) : useEvidence ? evidenceSystem(n) : takeawaysSystem(n), videoId) + postEvidenceRule(videoId);
  const user = (part: readonly Segment[]) => `Title: ${source.title}\n\n${evidenceLabel(videoId)} segments:\n${renderSegments(part)}`;
  const schema = (n: number) => useEvidence ? evidenceSchema(n) : takeawaysSchema(n);
  const parts = splitParts(source.segments, settings.maxCharsPerCall);
  const perPart = parts.length > 1 ? Math.min(5, drafts) : drafts;
  const callCost = (chars: number, tokens: number) => estimateCallUsd(chars, tokens, settings.inputUsdPerMillion, settings.outputUsdPerMillion);
  const partCosts = parts.map(part => callCost(system(perPart).length + user(part).length, settings.maxTokens));
  const selectionCost = parts.length > 1 ? callCost(4_000 + parts.length * perPart * 700, 600) : 0;
  await context.ensureBudget(partCosts.reduce((a, b) => a + b, 0) + selectionCost);

  const answers = await Promise.all(parts.map((part, index) => context.call<unknown>({
    model: settings.model, system: system(perPart), user: user(part),
    schemaName: 'takeaways', schema: schema(perPart), maxTokens: settings.maxTokens,
    ...(settings.reasoningEffort ? { reasoningEffort: settings.reasoningEffort } : {}),
  }, partCosts[index]!)));
  let candidates: Candidate[] = [];
  const seen = new Set<string>();
  const drops: Drops = {};
  for (const answer of answers) {
    for (const candidate of validTakeaways(answer.value, source.segments, perPart, useEvidence, drops)) {
      if (seen.has(candidate.text.toLowerCase())) { drops.duplicate = (drops.duplicate ?? 0) + 1; continue; }
      seen.add(candidate.text.toLowerCase());
      candidates.push(candidate);
    }
  }
  if (v3) candidates = applyRules(candidates, source.segments, source.title, drops);
  if (parts.length > 1 && candidates.length > max) {
    const list = candidates.map((c, i) => `${i + 1}. ${c.text}\n   Cited: ${quoteFor(source.segments, c.from, c.to)!.slice(0, 600)}`).join('\n');
    const pick = await context.call<{ choices?: unknown }>({
      model: settings.model, system: sourcePrompt(selectionSystem(max), videoId), user: `Title: ${source.title}\n\nCandidates:\n${list}`,
      schemaName: 'selection', schema: selectionSchema(max), maxTokens: 600,
    }, selectionCost);
    const chosen = Array.isArray(pick.value.choices)
      ? [...new Set(pick.value.choices.map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= candidates.length))] : [];
    candidates = chosen.length ? chosen.map(n => candidates[n - 1]!) : candidates;
  }
  candidates = candidates.slice(0, max);
  const rows: TakeawayRow[] = candidates.map((c, index) => ({
    video_id: videoId, version, position: index + 1, text: c.text, segment_from: c.from, segment_to: c.to,
    quote: quoteFor(source.segments, c.from, c.to)!, start_seconds: post ? null : source.segments[c.from - 1]!.start,
  }));
  await deps.store.replaceTakeaways(videoId, version, rows);
  return {
    model: answers[0]?.model ?? settings.model,
    note: `${rows.length} takeaways from ${parts.length} part(s)${Object.keys(drops).length ? `; dropped ${dropNote(drops)}` : ''}`,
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
    jobs: videoIds.map(videoId => ({ videoId, version: sourceVersion(version, videoId) })),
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

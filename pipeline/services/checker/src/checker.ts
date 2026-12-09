import { INSTAGRAM_POST_ID } from '../../../shared/instagram-media';
import { postEvidenceRule, sourcePrompt } from '../../../shared/post-prompts';
import { SOCIAL_POST_ID } from '../../../shared/source-ids';
import { modelSettings, runJobs, type AnalysisStore, type Job, type JobContext, type JobOutcome } from '../../../shared/analysis';
import { keywordRuleProblems, snippetAround, takeawayRules, type NamedElsewhere } from '../../../shared/grounding';
import { estimateCallUsd, type callJson } from '../../../shared/openrouter';
import { numberSetting, stringSetting } from '../../../shared/service';
import { VERSION, type DraftKind, type Segment } from '../../../shared/types';

export interface TakeawayItem { id: number; text: string; quote: string; segment_from: number; segment_to: number }
export interface KeywordItem { id: number; name: string; kind: string; segments: number[] }
export interface VerdictRow {
  item_type: 'takeaway' | 'keyword'; item_id: number; video_id: string; checker_version: string;
  verdict: 'pass' | 'borderline' | 'fail'; confidence: number | null; reasons: string[];
}

export interface CheckerStore extends AnalysisStore {
  segments(videoId: string): Promise<Segment[] | null>;
  /** Video and channel titles, used as context for the name rule. */
  video(videoId: string): Promise<{ title: string; channel: string | null }>;
  takeaways(videoId: string, version: string): Promise<TakeawayItem[]>;
  keywords(videoId: string, version: string): Promise<KeywordItem[]>;
  saveVerdicts(rows: VerdictRow[]): Promise<void>;
  pending(checkerVersion: string, limit: number, now: Date): Promise<Array<{ video_id: string; kind: DraftKind; version: string }>>;
}

export interface CheckerDeps { store: CheckerStore; apiKey: string; now: () => Date; callJson?: typeof callJson }

export interface CheckJob extends Job { kind: DraftKind; draftVersion: string; checkerVersion: string }

/** ck1 to ck4: confidence in the verdict itself. An "uncertain" item with high confidence is one the checker is sure it cannot judge. */
const VERDICT_SCALE = 'confidence is a number from 0 to 1 for your verdict. reason is under 120 characters.';

export const takeawayCheckSystem = `You check takeaways written from a video transcript. You get the video's title and channel. For each item you get the takeaway, the transcript text it cites, one neighbouring segment before and after marked as context, and sometimes lines showing where the video names something the cited text only calls "it", "this", "he" or "they".

Judge each item only against the supplied text:
- supported: every fact in the takeaway, including numbers, units, dates and qualifiers such as "up to", "about" or "I think", is stated or directly implied by the cited text, and nothing important is misrepresented. A name may come from the "Named elsewhere" lines, the title or the channel when it clearly identifies what the cited text is about. Plain paraphrase, simplification and leaving out minor details are fine when the meaning does not change.
- unsupported: any fact is missing, contradicted, exaggerated or generalized; a belief, guess, rumour or prediction is stated as a fact; or a statement is attributed to someone the supplied text, title and channel do not show said it.
- uncertain: the text is ambiguous or garbled, or you cannot tell.

` + VERDICT_SCALE;

export const keywordCheckSystem = `You check keywords extracted from a video transcript. For each item you get the keyword, its kind, and the transcript segments where it appears.

Judge each item only against the supplied text:
- supported: the keyword is named correctly, its kind (person, organization, product, place, topic or other) is right, and the video substantively discusses it.
- unsupported: it is misnamed, has the wrong kind, or is only a passing mention.
- uncertain: you cannot tell from the text.

` + VERDICT_SCALE;

/** ck5 on: the owner's rule is about how likely an item is right, so the checker estimates exactly that. */
const ACCURACY_SCALE = `confidence is your estimate, from 0 to 1, of how likely the item is accurate to the supplied text. It is not how sure you are of your verdict. Supported items are usually 0.8 or higher and unsupported items below 0.3. For an uncertain item give your honest estimate: above 0.5 when it is more likely right than wrong, for example when a garbled word still clearly means what the item says; below 0.5 when it is more likely wrong or a key fact cannot be checked. reason is under 120 characters.`;

/** Checker versions from ck5 on ask how likely each item is accurate. */
export function accuracyScale(checkerVersion: string): boolean {
  const n = /^ck(\d+)$/.exec(checkerVersion)?.[1];
  return n !== undefined && Number(n) >= 5;
}

/** The checker's system prompt for this kind and version. */
export function checkSystem(kind: DraftKind, checkerVersion: string): string {
  const prompt = kind === 'takeaways' ? takeawayCheckSystem : keywordCheckSystem;
  return accuracyScale(checkerVersion) ? prompt.replace(VERDICT_SCALE, ACCURACY_SCALE) : prompt;
}

export const checkSchema = {
  type: 'object', additionalProperties: false, required: ['results'],
  properties: {
    results: {
      type: 'array',
      items: {
        type: 'object', additionalProperties: false, required: ['id', 'verdict', 'confidence', 'reason'],
        properties: {
          id: { type: 'integer' }, verdict: { type: 'string', enum: ['supported', 'unsupported', 'uncertain'] },
          confidence: { type: 'number' }, reason: { type: 'string' },
        },
      },
    },
  },
};

const segmentText = (segments: readonly Segment[], n: number) => segments[n - 1]?.text ?? '';

export interface VideoInfo { title: string; channel: string | null }

export function takeawayPrompt(items: readonly TakeawayItem[], segments: readonly Segment[], info?: VideoInfo,
  elsewhere: ReadonlyMap<number, readonly NamedElsewhere[]> = new Map(), source = 'video'): string {
  const header = info?.title ? `${source === 'post' ? 'Post' : 'Video'}: ${info.title}${info.channel ? ` (channel: ${info.channel})` : ''}\n\n` : '';
  return header + items.map((item, index) => [
    `Item ${index + 1}`,
    `Takeaway: ${item.text}`,
    `Context before: ${segmentText(segments, item.segment_from - 1) || `(start of ${source})`}`,
    `Cited text: ${item.quote}`,
    `Context after: ${segmentText(segments, item.segment_to + 1) || `(end of ${source})`}`,
    ...(elsewhere.get(item.id) ?? []).map(n => `Named elsewhere in the ${source}: ${n.name} (segment ${n.segment}: "${n.snippet}")`),
  ].join('\n')).join('\n\n');
}

export function keywordPrompt(items: readonly KeywordItem[], segments: readonly Segment[], focused = false): string {
  // Two passages per keyword are enough to judge naming and substance, at a third of the cost.
  return items.map((item, index) => [
    `Item ${index + 1}`, `Keyword: ${item.name} (${item.kind})`,
    ...(focused ? keywordPassages(item, segments)
      : item.segments.slice(0, 2).map(n => `Segment ${n}: ${segmentText(segments, n).slice(0, 400)}`)),
  ].join('\n')).join('\n\n');
}

/** ck5 on: cited segments that name the keyword come first, each centred on the mention.
 * ck4 showed the first 400 characters, which often cut off the name and sent the item to the owner. */
export function keywordPassages(item: KeywordItem, segments: readonly Segment[]): string[] {
  const named = item.segments.filter(n => keywordRuleProblems(item.name, [segmentText(segments, n)]).length === 0);
  return [...named, ...item.segments.filter(n => !named.includes(n))].slice(0, 2)
    .map(n => `Segment ${n}: ${snippetAround(segmentText(segments, n), item.name, 200)}`);
}

export type ModelVerdict = { id: number; verdict: 'supported' | 'unsupported' | 'uncertain'; confidence: number; reason: string };

/** Map the model's answer for items 1..count to pass, borderline or fail.
 * Verdict scale (ck1-ck4): pass needs "supported" at passConfidence or more.
 * Accuracy scale (ck5 on): "unsupported" fails; any other item publishes when its
 * accuracy estimate reaches passConfidence, and only items below it go to the owner. */
export function mapVerdicts(value: unknown, count: number, passConfidence: number, accuracy = false): Array<Pick<VerdictRow, 'verdict' | 'confidence' | 'reasons'>> {
  const results = (value as { results?: unknown })?.results;
  const byId = new Map<number, ModelVerdict>();
  if (Array.isArray(results)) {
    for (const raw of results) {
      const r = raw as ModelVerdict;
      if (Number.isInteger(r?.id) && r.id >= 1 && r.id <= count && !byId.has(r.id) && ['supported', 'unsupported', 'uncertain'].includes(r.verdict)) byId.set(r.id, r);
    }
  }
  return Array.from({ length: count }, (_, index) => {
    const r = byId.get(index + 1);
    if (!r) return { verdict: 'borderline' as const, confidence: null, reasons: ['not judged'] };
    const confidence = Math.min(1, Math.max(0, Number.isFinite(Number(r.confidence)) ? Number(r.confidence) : 0));
    const reason = typeof r.reason === 'string' ? r.reason.slice(0, 200) : '';
    const verdict = r.verdict === 'unsupported' ? 'fail' as const
      : (accuracy || r.verdict === 'supported') && confidence >= passConfidence ? 'pass' as const : 'borderline' as const;
    return { verdict, confidence, reasons: reason ? [reason] : [] };
  });
}

export async function checkDrafts(job: CheckJob, context: JobContext, deps: CheckerDeps): Promise<JobOutcome> {
  const segments = await deps.store.segments(job.videoId);
  if (!segments) throw new Error('transcript is not ready');
  const strong = modelSettings(context.service, { model: 'openai/gpt-6.2-sol', input: 2, output: 10, maxTokens: 3000 });
  // Keyword checks are simpler; a cheaper model from a different family than the keyword drafter.
  const settings = job.kind === 'keywords' ? {
    ...strong,
    model: stringSetting(context.service, 'keywordModel', 'openai/gpt-6-luna-pro', /^[a-z0-9-]+\/[A-Za-z0-9._:-]{1,100}$/),
    inputUsdPerMillion: numberSetting(context.service, 'keywordInputUsdPerMillion', 0.1, 0, 100),
    outputUsdPerMillion: numberSetting(context.service, 'keywordOutputUsdPerMillion', 0.5, 0, 200),
  } : strong;
  const passConfidence = numberSetting(context.service, 'passConfidence', 0.5, 0, 1);
  const itemType = job.kind === 'takeaways' ? 'takeaway' as const : 'keyword' as const;
  const takeaways = job.kind === 'takeaways' ? await deps.store.takeaways(job.videoId, job.draftVersion) : [];
  const keywords = job.kind === 'keywords' ? await deps.store.keywords(job.videoId, job.draftVersion) : [];
  const rows: VerdictRow[] = [];
  const base = { item_type: itemType, video_id: job.videoId, checker_version: job.checkerVersion };
  const info: VideoInfo = job.kind === 'takeaways' ? await deps.store.video(job.videoId) : { title: '', channel: null };
  const nearby = (item: TakeawayItem) => [item.segment_from - 2, item.segment_from - 1, item.segment_to + 1, item.segment_to + 2]
    .map(n => segmentText(segments, n)).concat(info.title, info.channel ?? '').join(' ');
  // Rules first: failures need no AI call. Names the video gives outside the cited text go to the AI check with where they appear.
  const toJudge: Array<TakeawayItem | KeywordItem> = [];
  const elsewhere = new Map<number, NamedElsewhere[]>();
  for (const item of [...takeaways, ...keywords]) {
    let problems: string[];
    if ('quote' in item) {
      const rules = takeawayRules(item.text, item.quote, nearby(item), segments);
      problems = rules.problems;
      if (rules.elsewhere.length) elsewhere.set(item.id, rules.elsewhere.slice(0, 4));
    } else problems = keywordRuleProblems(item.name, item.segments.map(n => segmentText(segments, n)));
    if (problems.length) rows.push({ ...base, item_id: item.id, verdict: 'fail', confidence: 1, reasons: problems.slice(0, 5) });
    else toJudge.push(item);
  }
  let model: string | null = null;
  if (toJudge.length) {
    const system = sourcePrompt(checkSystem(job.kind, job.checkerVersion), job.videoId) + postEvidenceRule(job.videoId);
    const user = job.kind === 'takeaways' ? takeawayPrompt(toJudge as TakeawayItem[], segments, info, elsewhere, SOCIAL_POST_ID.test(job.videoId) ? 'post' : 'video') : keywordPrompt(toJudge as KeywordItem[], segments, accuracyScale(job.checkerVersion));
    const estimate = estimateCallUsd(system.length + user.length, settings.maxTokens, settings.inputUsdPerMillion, settings.outputUsdPerMillion);
    await context.ensureBudget(estimate);
    const answer = await context.call<unknown>({
      model: settings.model, system, user, schemaName: 'verdicts', schema: checkSchema, maxTokens: settings.maxTokens,
      ...(settings.reasoningEffort ? { reasoningEffort: settings.reasoningEffort } : {}),
    }, estimate);
    model = answer.model;
    mapVerdicts(answer.value, toJudge.length, passConfidence, accuracyScale(job.checkerVersion)).forEach((mapped, index) => rows.push({ ...base, item_id: toJudge[index]!.id, ...mapped }));
  }
  if (rows.length) await deps.store.saveVerdicts(rows);
  const count = (v: VerdictRow['verdict']) => rows.filter(r => r.verdict === v).length;
  return { model, note: `${job.kind}: ${count('pass')} pass, ${count('borderline')} borderline, ${count('fail')} fail` };
}

export function checkJob(checkerVersion: string, videoId: string, kind: DraftKind, draftVersion: string): CheckJob {
  return { videoId, kind, draftVersion, checkerVersion, version: `${checkerVersion}:${kind}:${draftVersion}` };
}

export async function runChecks(deps: CheckerDeps, drafts: Array<{ videoId: string; kind: DraftKind; version: string }>) {
  const service = await deps.store.service();
  const checkerVersion = stringSetting(service, 'version', 'ck1', VERSION);
  // Optional allow-list of draft versions worth checking; others are skipped at no cost.
  const only = Array.isArray(service.settings.onlyDraftVersions) ? service.settings.onlyDraftVersions.filter((v): v is string => typeof v === 'string') : null;
  return runJobs<CheckJob>({
    name: 'checker', store: deps.store, apiKey: deps.apiKey, now: deps.now,
    ...(deps.callJson ? { callJson: deps.callJson } : {}),
    jobs: drafts.filter(d => VERSION.test(d.version) && (!INSTAGRAM_POST_ID.test(d.videoId) || d.version.endsWith(':ig1'))).map(d => checkJob(checkerVersion, d.videoId, d.kind, d.version)),
    work: async (job, context) => only && !only.includes(INSTAGRAM_POST_ID.test(job.videoId) ? job.draftVersion.slice(0, -4) : job.draftVersion)
      ? { model: null, note: `skipped: ${job.draftVersion} is not in onlyDraftVersions`, status: 'skipped' as const }
      : checkDrafts(job, context, deps),
  });
}

export async function sweepChecks(deps: CheckerDeps) {
  const service = await deps.store.service();
  if (!service.enabled) return { skipped: 'disabled' as const };
  const checkerVersion = stringSetting(service, 'version', 'ck1', VERSION);
  const pending = await deps.store.pending(checkerVersion, numberSetting(service, 'sweepLimit', 25, 1, 100), deps.now());
  return runChecks(deps, pending.map(p => ({ videoId: p.video_id, kind: p.kind, version: p.version })));
}

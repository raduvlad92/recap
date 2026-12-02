import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { validateAutomaticRecap } from '../../../netlify/functions/_shared/automatic-content';
import { AnalysisError } from '../../../netlify/functions/_shared/content-analysis-model';
import { RECAP_GENERATED_POINT_CHARACTERS, repairRecapVerificationOffsets, validateRecapVerification, type RecapPoint } from '../../../netlify/functions/_shared/recap-quality';
import { contentHash } from '../../../src/lib/content-processing';
import { findLiteralNameOccurrences, minePatternNames } from '../../../scripts/lib/keyword-learning.mjs';

type Transcript = { channel: string; content_hash: string; content: string; task: string };
type Receipt = { actual_usd: string; prompt: string; val: unknown };
type Pick = [number, string] | null;

globalThis.fetch = () => { throw new Error('offline_replay_network_forbidden'); };

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const read = <T,>(path: string): T => JSON.parse(readFileSync(path, 'utf8'));
const literal = (text: string, label: string) => findLiteralNameOccurrences(text, label).length > 0;
const segmenter = new Intl.Segmenter('en', { granularity: 'sentence' });

function spanChoices(content: string) {
 const sentences = [...segmenter.segment(content)];
 const candidates = sentences.map((item, index) => {
  const quote = item.segment.trim();
  const next = sentences[index + 1];
  const pair = next ? content.slice(item.index, next.index + next.segment.length).trim() : quote;
  const evidenceQuote = pair.length <= 325 && quote.length < 145 ? pair : quote;
  const names = evidenceQuote.match(/\b(?:[A-Z]{2,}|[A-Z][a-z]+(?: [A-Z][a-z]+)+|[A-Za-z]+\d+[A-Za-z\d]*)\b/gu) ?? [];
  const score = Math.min(names.length, 5) * 2 + Number(/\d/u.test(evidenceQuote)) * 2
   + Number(/\b(?:announced|requires|supports|results|measured|tested|removed|released|includes|refused|confirmed|showed|launched|rated|performance|percent|expected|available)\b/iu.test(evidenceQuote)) * 4
   - Number(/\b(?:sponsored|sponsor|affiliate|buy now|link below|subscribe|April Fools'|just kidding)\b/iu.test(evidenceQuote)) * 8
   - Number(/^(?:I|it|they|he|she|these|if|so|but|and|this|that)\b/iu.test(evidenceQuote)) * 4;
  return { start: item.index, evidenceQuote, score };
 }).filter(({ start, evidenceQuote }) => evidenceQuote.length >= 69 && evidenceQuote.length <= 325
  && content.indexOf(evidenceQuote) === start && content.indexOf(evidenceQuote, start + 1) === -1);
 return [0, 1, 2].map(third => candidates.filter(row => Math.floor(row.start * 3 / content.length) === third)
  .sort((a, b) => b.score - a.score || a.start - b.start).slice(0, 2));
}

function replayBaseline(receipts: Receipt[], cohort: Transcript[]) {
 const [draft, ...checks] = receipts;
 const { content, sourceHash } = JSON.parse(draft.prompt);
 const { highlights } = draft.val as { highlights: RecapPoint[] };
 if (contentHash(content) !== sourceHash || !cohort.some(row => row.content === content)) throw new Error('baseline_source_mismatch');
 const checked = new Set<string>();
 const verdicts = checks.flatMap(({ prompt, val }) => {
  const input = JSON.parse(prompt);
  if (input.sourceHash !== sourceHash || input.sourceContext.text !== content || input.sourceContext.start !== 0) throw new Error('baseline_checker_source_mismatch');
  const points = input.findings.map(({ text, evidenceSpan }: { text: string; evidenceSpan: { start: number; end: number } }) => {
   const point = { text, evidenceQuote: content.slice(evidenceSpan.start, evidenceSpan.end) };
   if (checked.has(point.text) || !highlights.some(row => row.text === point.text && row.evidenceQuote === point.evidenceQuote)) {
    throw new Error('baseline_finding_mismatch');
   }
   checked.add(point.text);
   return point;
  });
  return validateRecapVerification(repairRecapVerificationOffsets(val, points), points, content, sourceHash);
 });
 if (new Set(highlights.map(point => point.text)).size !== 3 || verdicts.length !== highlights.length) throw new Error('incomplete_baseline');
 return { candidates: highlights.length, checkerPassed: verdicts.filter(row => row.supported).length,
  checkerWithheld: verdicts.filter(row => !row.supported).length, historicalUsd: receipts.reduce((sum, row) => sum + Number(row.actual_usd), 0).toFixed(8) };
}

function keywordCounts(content: string) {
 const source = content.replace(/\s+/gu, ' ');
 const inventory = minePatternNames(source, { precision: 'focused' }).names.flatMap(label => {
  const count = findLiteralNameOccurrences(source, label).length;
  // Recover the exact source span a whitespace-normalized occurrence would cite.
  const uncollapsed = label.split(' ').map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+');
  const hit = [...content.matchAll(new RegExp(uncollapsed, 'gu'))].find(match =>
   findLiteralNameOccurrences(content, match[0]).some(row => row.start === match.index));
  if (!hit || !count) return [];
  return [{ label, quote: hit[0], count, start: hit.index }];
 }).sort((a, b) => b.count - a.count || a.start - b.start);
 const before = inventory.slice(0, 15);
 const exact = inventory.filter(row => literal(row.quote, row.label));
 return { before: before.length, exactInBefore: before.filter(row => literal(row.quote, row.label)).length,
  after: exact.slice(0, 15).length };
}

const [pilotPath, archivePath, baselinePath, pickPath, spotCheckPath] = process.argv.slice(2);
const pilot = read<Transcript[]>(pilotPath).filter(row => row.task === 'recap');
const archive = read<Transcript[]>(archivePath).filter(row => row.task === 'recap');
const cohort = [...pilot, ...archive.filter(row => row.channel === 'TechLinked' &&
 !pilot.some(saved => saved.content_hash === row.content_hash)).slice(0, 2), ...archive.filter(row => row.channel === 'ShortCircuit').slice(0, 3)];
if (cohort.length !== 10 || new Set(cohort.map(row => row.content_hash)).size !== cohort.length ||
 cohort.some(row => contentHash(row.content) !== row.content_hash)) throw new Error('cohort_source_mismatch');

const picks = read<Pick[][]>(pickPath);
if (picks.length !== cohort.length || picks.some(row => row.length !== 3)) throw new Error('incomplete_picks');
const rows = cohort.flatMap(({ content, channel, content_hash }, index) => spanChoices(content).map((choices, third) => {
 const id = (index + 1) + '.' + (third + 1);
 const pick = picks[index][third];
 if (!pick) return { id, channel, state: 'omitted' as const };
 const selected = choices[pick[0] - 1];
 if (!selected) throw new Error('missing_selected_span');
 const { evidenceQuote, start } = selected;
 try {
  const [point] = validateAutomaticRecap({ readComplete: true, highlights: [{ text: pick[1], evidenceQuote }] }, content);
  if (point.text.length > RECAP_GENERATED_POINT_CHARACTERS || /[\uD800-\uDFFF]/u.test(point.text)) {
   throw new AnalysisError('automatic_recap_unsupported_draft');
  }
  return { id, channel, state: 'valid' as const, point, context: content.slice(Math.max(0, start - 150), start + evidenceQuote.length + 150),
   sampleRank: hash('flow4-20261202:' + content_hash + ':' + third) };
 } catch (error) {
  if (!(error instanceof AnalysisError)) throw error;
  return { id, channel, state: 'withheld' as const, code: error.code };
 }
}));
const valid = rows.filter(row => row.state === 'valid');
const spotCheck = valid.toSorted((a, b) => a.sampleRank.localeCompare(b.sampleRank)).slice(0, 20);
writeFileSync(spotCheckPath, JSON.stringify(spotCheck, null, 2), { mode: 0o600, flag: 'wx' });
const normalizedOnly = 'TCL\nCSOT';
const wrongQuote = 'CSOT showed its new monitor.';
if (!literal(normalizedOnly.replace(/\s+/gu, ' '), 'TCL CSOT') || literal(normalizedOnly, 'TCL CSOT') ||
 !literal('TCL CSOT showed its new monitor.', 'TCL CSOT') || literal(wrongQuote, 'TCL CSOT') ||
 literal('Project Helix', 'Heli')) throw new Error('keyword_negative_control_failed');
console.log(JSON.stringify({
 baseline: replayBaseline(read<Receipt[]>(baselinePath), cohort),
 sourceDigests: [pilotPath, archivePath, baselinePath, pickPath].map(path => hash(readFileSync(path, 'utf8'))),
 recap: { slots: rows.length, drafted: rows.filter(row => row.state !== 'omitted').length, structurallyValid: valid.length,
  withheld: rows.filter(row => row.state === 'withheld'), selectedSpotCheck: spotCheck.map(row => row.id), freshCheckerVerdicts: 0 },
 keywords: cohort.map(({ content, channel }, index) => ({ video: index + 1, channel, ...keywordCounts(content) })),
 keywordNegativeControls: 3,
 devModelCalls: 0,
 devModelUsd: 0,
}, null, 2));

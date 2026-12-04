import { readFileSync } from 'node:fs';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { SourceUpdate } from '../src/lib/types';
import { contentHash } from '../src/lib/content-processing';
import { assertAutomaticRecapVerifierCapacity, automaticVideoRecapAdmission, createAutomaticContentWorker, createAutomaticLearningCaller, generateAutomaticContent, type AutomaticContentClaim } from '../netlify/functions/_shared/automatic-content';
import { analysisLimits, conservativeCallUsd, type GenerationResult } from '../netlify/functions/_shared/content-analysis-model';
import { analysisRuntimeEnv } from '../netlify/functions/_shared/content-analysis-runtime';
import { VIDEO_KEYWORD_BATCH_PLAN } from '../netlify/functions/_shared/automatic-video-keywords';
import type { KeywordLearningInput } from '../netlify/functions/_shared/keyword-learning';
import * as learning from '../netlify/functions/_shared/keyword-learning';
import { recapEvidence, repairRecapVerificationOffsets, validateRecapVerification, type RecapPoint } from '../netlify/functions/_shared/recap-quality';
import { groundVideoRecapPoint } from '../netlify/functions/_shared/video-recap-grounding';
import replay from './fixtures/automatic-video-rerun.json';

const env = (name: string) => ({ APP_URL: 'https://example.com', CONTENT_ANALYSIS_WORKER_SECRET: 'f'.repeat(40) })[name];
const checkedUsd = .001;
const primary = 'The casing kept the components cool under a sustained workload.';
const secondary = 'The repair took roughly an hour after the replacement arrived.';
const tail = 'The final trial found the matching bracket reduced vibration.';
const makePoint = (quote: string): RecapPoint => ({ text: quote, evidenceQuote: quote });
const settled = (value: unknown): GenerationResult => ({ value, providerId: 'offline-fixture', actualUsd: checkedUsd, observedUsd: checkedUsd });
type SavedFailure = { value: unknown; validationError: GenerationResult['validationError']; actualUsd: number };
function fromFailure(saved: SavedFailure): GenerationResult {
 return { ...settled(saved.value), validationError: saved.validationError, actualUsd: saved.actualUsd, observedUsd: saved.actualUsd };
}
function claim(content = primary + '\n' + secondary, task: 'keywords' | 'recap' = 'recap'): AutomaticContentClaim {
 const record: SourceUpdate = { id: 'fixture', sourceId: 'test', contributorIds: [], title: 'No title evidence', summary: '',
  url: 'https://example.com/video', publishedAt: '2026-11-25T00:00:00Z', format: 'video', contentKind: 'transcript',
  topics: [], brands: [], sponsors: [], references: [], insights: [], isSample: false, content };
 return { record, leaseToken: 'test', task: { id: 'test', update_id: record.id, user_id: 'test', task, content_hash: contentHash(content), session_id: '12345678-1234-4234-8234-123456789012' } };
}
function verdicts(input: KeywordLearningInput, original: string, assessment = true) {
 const prompt = JSON.parse(input.request.prompt);
 const { text, start } = prompt.sourceContext;
 expect(original.slice(start, start + text.length)).toBe(text);
 return {
  sourceHash: input.sourceHash, readComplete: true,
  verdicts: prompt.findings.map((finding: { index: number; text: string; evidenceSpan: { start: number; end: number; quoteHash: string } }) => {
   const { evidenceSpan, text: findingText } = finding;
   const quote = original.slice(evidenceSpan.start, evidenceSpan.end);
   expect(quote).toBe(text.slice(evidenceSpan.start - start, evidenceSpan.end - start));
   expect(quote).toBeTruthy();
   const status = assessment ? 'entailed' : 'insufficient';
   return { index: finding.index, quoteHash: evidenceSpan.quoteHash, status, wholeClaimSupported: assessment, contextConflict: false,
    reason: 'Fixture evidence judgment.', atoms: [{ start: 0, end: findingText.length, text: findingText, status, supportBasis: 'quote',
     supportingSpans: [{ start: 0, end: quote.length, text: quote }] }] };
  }),
 };
}
function modelResponse(input: KeywordLearningInput, original: string, quotes = [primary, secondary]) {
 const prompt = JSON.parse(input.request.prompt);
 if (prompt.task === 'recap_check') return settled(verdicts(input, original));
 if (prompt.task === 'recap_veto') return settled({ sourceHash: input.sourceHash, readComplete: true, clear: prompt.findings.map(() => true) });
 if (prompt.task === 'recap_select_spans') {
  const limit = Number(input.originalKey!.split(':')[5]);
  return settled({ readComplete: true, spans: quotes.filter(quote => prompt.content.includes(quote)).slice(0, limit) });
 }
 expect(prompt.task).toBe('recap_write_takeaways');
 return settled({ readComplete: true, highlights: prompt.spans.map((text: string, spanIndex: number) => ({ spanIndex, text })) });
}
function wire(request: KeywordLearningInput) {
 const limits = analysisLimits(analysisRuntimeEnv(() => undefined, request.model, 1, request.originalKey));
 expect(conservativeCallUsd(request.request, limits)).toBeLessThanOrEqual(.10);
 expect(() => learning.parseKeywordLearningInput(request)).not.toThrow();
 expect(Buffer.byteLength(JSON.stringify(request))).toBeLessThan(220000);
}

describe('automatic video analysis without paid calls', () => {
 beforeEach(() => vi.stubGlobal('fetch', vi.fn(() => { throw Error('Offline replay attempted network I/O'); })));
 afterEach(() => vi.unstubAllGlobals());
 it.each([0,1])('continues to exact keywords when only %s of two takeaway candidates survive', async kept => {
  const content = primary + '\n' + secondary + '\nAlderbox partnered with Nova\nPay for a demo.';
  const recap = claim(content);
  const keywords = claim(content,'keywords');
  const store = {
   sync:vi.fn().mockResolvedValue({synchronized:2}),
   claim:vi.fn().mockResolvedValueOnce(recap).mockResolvedValueOnce(keywords).mockResolvedValue(null),
   finish:vi.fn().mockResolvedValue(null),
  };
  const call = async (input:KeywordLearningInput) => {
   if(input.originalKey?.startsWith('automatic-video:v1:recap:')){
    if(JSON.parse(input.request.prompt).task!=='recap_check')return modelResponse(input,content);
    const refused=verdicts(input,content,false);
    if(kept)refused.verdicts[0]=verdicts(input,content).verdicts[0];
    return settled(refused);
   }
   if(input.request.role==='extractor')return settled({names:['Alderbox','Nova Pay'],uncertainNames:[]});
   const {candidates} = JSON.parse(input.request.prompt.slice(input.request.prompt.lastIndexOf('\n')+1));
   return settled({readComplete:true,verdicts:candidates.map(({candidateIndex}: {candidateIndex:number})=>[candidateIndex,0,0]),missingNames:[]});
  };
  const stats = await createAutomaticContentWorker({env,store,call})();
  expect(stats).toMatchObject({queuedForReview:kept+1,blocked:kept?0:1});
  if(kept)expect(store.finish).toHaveBeenNthCalledWith(1,recap,
    expect.objectContaining({proposal:{highlights:[makePoint(primary)]}}));
  else expect(store.finish).toHaveBeenNthCalledWith(1,recap,null,'automatic_recap_empty_requires_review');
  expect(store.finish).toHaveBeenNthCalledWith(2,keywords,
    expect.objectContaining({proposals:[expect.objectContaining({label:'Alderbox'})]}));
 });
 it('checks one exact local window per focused takeaway and keeps the full-transcript veto',async()=>{
  const content='Introductory background. '.repeat(350)+primary+' '+secondary+' Background review notes. '.repeat(350);
  const atomic:string[]=[];
  const vetoed:Array<{start:number;text:string}>=[];
  const output=await generateAutomaticContent(claim(content),async input=>{
   const prompt=JSON.parse(input.request.prompt);
   if(prompt.task==='recap_check'){
    expect(prompt.findings).toHaveLength(1);
    const {start,text}=prompt.sourceContext;
    expect(content.slice(start,start+text.length)).toBe(text);
    expect(text.length).toBeLessThan(1250);
    atomic.push(prompt.findings[0].text);
   }
   if(prompt.task==='recap_veto'){
    vetoed.push(prompt.sourceContext);
    expect(prompt.findings).toEqual([primary,secondary]);
    return settled({sourceHash:input.sourceHash,readComplete:true,clear:[true,false]});
   }
   return modelResponse(input,content);
  },undefined,{videoBudget:async()=>({maximumUsd:.30,maximumCalls:100,focused:true}),publishCheckedRecaps:true});
  expect(atomic).toEqual([primary,secondary]);
  expect(output.recapDecisions?.map(({disposition,confidencePercent})=>({disposition,confidencePercent}))).toEqual([
   {disposition:'publish',confidencePercent:100},{disposition:'contradicted',confidencePercent:0},
  ]);
  expect(vetoed[0].start).toBe(0);
  expect(vetoed.at(-1)!.start+vetoed.at(-1)!.text.length).toBe(content.length);
  expect(vetoed.every(({start,text},index)=>content.slice(start,start+text.length)===text
   &&(index===0||start<=vetoed[index-1].start+vetoed[index-1].text.length))).toBe(true);
  expect(output.proposal?.highlights).toEqual([makePoint(primary)]);
 });
 it('batches keyword judgments once across exact passages and excludes unbound names before the checker',async()=>{
  const content='Alderbox was announced. '+'ordinary supporting context. '.repeat(500)+'BrambleDock is shipping. Nova\nPay was a sponsor.';
  const source=claim(content,'keywords');
  const check=vi.fn(({content:passages,candidates}:{content:string;candidates:Array<{name:string;candidateIndex:number}>})=>{
   expect(passages.split('\n[… omitted transcript text …]\n').every(passage=>content.includes(passage))).toBe(true);
   expect(candidates.map(candidate=>candidate.name)).toEqual(expect.arrayContaining(['Alderbox','BrambleDock']));
   expect(candidates.map(candidate=>candidate.name)).not.toContain('Nova Pay');
   expect(candidates.map(candidate=>candidate.name)).not.toContain('Fabricated Name');
   return settled({readComplete:true,verdicts:candidates.map(({candidateIndex,name})=>
    [candidateIndex,0,['Alderbox','BrambleDock'].includes(name)?0:2]),missingNames:[]});
  });
  const output=await generateAutomaticContent(source,async input=>{
   wire(input);
   expect(input.originalKey).toContain(VIDEO_KEYWORD_BATCH_PLAN);
   if(input.request.role==='checker')return check(JSON.parse(input.request.prompt.slice(input.request.prompt.lastIndexOf('\n')+1)));
   return settled({names:['Alderbox','BrambleDock','Fabricated Name','Nova Pay'],uncertainNames:[]});
  },undefined,{combinedVideoKeywords:true});
  expect(check).toHaveBeenCalledOnce();
  expect(output.proposals?.map(row=>row.label)).toEqual(['Alderbox','BrambleDock']);
 });
 it('carries real checker scores and rejects verdicts inconsistent with the cutoff', async()=>{
  const content='Alderbox was announced. BrambleDock is shipping.';
  const run=(acceptedScore:number)=>generateAutomaticContent(claim(content,'keywords'),async input=>{
   expect(input.originalKey).toContain('keywords:scored-v1:');
   if(input.request.role!=='checker')return settled({names:['Alderbox','BrambleDock'],uncertainNames:[]});
   const {candidates}=JSON.parse(input.request.prompt.slice(input.request.prompt.lastIndexOf('\n')+1));
   return settled({readComplete:true,verdicts:candidates.map(({candidateIndex,name}:{candidateIndex:number;name:string})=>
    name==='Alderbox'?[candidateIndex,0,0,acceptedScore]:name==='BrambleDock'?[candidateIndex,0,1,49]:[candidateIndex,0,2,0]),missingNames:[]});
  },undefined,{combinedVideoKeywords:true,scoredVideoKeywords:true});
  const result=await run(50);
  expect(result.proposals).toEqual(expect.arrayContaining([
   expect.objectContaining({label:'Alderbox',confidencePercent:50}),
   expect.objectContaining({label:'BrambleDock',confidencePercent:49}),
  ]));
  await expect(run(49)).rejects.toMatchObject({code:'checker_invalid_confidence'});
 });
 it.each([
  ['the named subject', 'This is the Juniper gateway. It has a quad-core chip, more than you would expect in a typical router.',
   'The Juniper gateway has a quad-core chip.'],
  ['the answer to a quoted question', 'Will the Zephyr console run PC games locally? No, it can only stream them from a PC.',
   'The Zephyr console streams PC games from a PC and cannot run them locally.'],
  ['the availability caveat', 'The Alder printer comes in graphite, aqua and teal. But the manufacturer lists all three colors in limited quantities.',
   'The Alder printer comes in graphite, aqua and teal, all in limited quantities.'],
  ['the measurement qualification', 'Formlab lists the Alder printer at plus or minus 0.08 mm XY tolerance. That is the lower limit, not the average.',
   'The Alder printer’s listed lower limit for XY tolerance is plus or minus 0.08 mm.'],
 ])('carries %s through writing and independent checking', async (_case, evidenceQuote, text) => {
  const content = `Unrelated introduction. ${evidenceQuote} Unrelated closing remarks.`;
  const run = vi.fn(async (input: KeywordLearningInput) => {
   wire(input);
   const prompt = JSON.parse(input.request.prompt);
   if (prompt.task === 'recap_select_spans') {
    expect(prompt.content).toBe(content);
    expect(prompt.instruction).toContain('name of the actual subject');
    expect(prompt.instruction).toContain('explicit answer');
    expect(prompt.instruction).toContain('material qualifications');
    return settled({ readComplete: true, spans: [evidenceQuote] });
   }
   if (prompt.task === 'recap_write_takeaways') {
    expect(prompt.spans).toEqual([evidenceQuote]);
    expect(input.request.prompt).not.toContain('Unrelated');
    return settled({ readComplete: true, highlights: [{ spanIndex: 0, text }] });
   }
   expect(prompt.task).toBe('recap_check');
   expect(prompt.sourceContext.text).toBe(content);
   expect(prompt.findings[0].evidenceSpan).toMatchObject({
    start: content.indexOf(evidenceQuote), end: content.indexOf(evidenceQuote) + evidenceQuote.length,
   });
   return settled(verdicts(input, content));
  });
  const result = await generateAutomaticContent(claim(content), run);
  expect(result.proposal?.highlights).toEqual([{ text, evidenceQuote }]);
  expect(run.mock.calls.map(([input]) => input.request.role)).toEqual(['extractor', 'extractor', 'checker']);
 });
 it('drops a question without its answer and prevents the writer from replacing a fixed quote', async () => {
  const question = 'Will the Zephyr console run PC games locally?';
  const content = `${question} We do not know. ${primary}`;
  const run = vi.fn(async (input: KeywordLearningInput) => {
   const prompt = JSON.parse(input.request.prompt);
   if (prompt.task === 'recap_select_spans') return settled({ readComplete: true, spans: [question, 'Fabricated transcript evidence.', primary] });
   expect(prompt.task).toBe('recap_write_takeaways');
   expect(prompt.spans).toEqual([primary]);
   return settled({ readComplete: true, highlights: [{ spanIndex: 0, text: 'It is unclear if the console runs PC games.', evidenceQuote: question }] });
  });
  await expect(generateAutomaticContent(claim(content), run)).rejects.toThrow('automatic_recap_empty_requires_review');
  expect(run).toHaveBeenCalledTimes(2);
 });
 it('withholds a correctly bound draft when the unchanged checker finds insufficient support', async () => {
  const source = claim();
  const run = vi.fn(async (input: KeywordLearningInput) => input.request.role === 'checker'
   ? settled(verdicts(input, source.record.content!, false)) : modelResponse(input, source.record.content!, [primary]));
  await expect(generateAutomaticContent(source, run)).rejects.toThrow('automatic_recap_empty_requires_review');
  expect(run).toHaveBeenCalledTimes(3);
 });
 it('replays the Q4omv56mTnY quote-only verdict with no redundant checker spans', async () => {
  const evidenceQuote=". I could listen to music like this. It's pretty pretty healthy mix. Honestly, the the bass isn't like I you know, I think I would like a little bit more bass. Uh but there's I feel like there's a healthy amount.";
  const text='The reviewer finds a healthy amount of bass but would like a little bit more.';
  const content='Test introduction ' + evidenceQuote + ' These are the closing remarks.';
  const source=claim(content),point={text,evidenceQuote},sourceHash=source.task.content_hash;
  // The recorded verdict and quote digest are unchanged. The full private
  // transcript hash is replaced with this excerpt fixture's hash.
  const verdict={index:0,quoteHash:'b4b35422fcbc9021e60f5b2db7ac39f2aee470db42d8f15c90281d5d7ececabc',
   status:'entailed',wholeClaimSupported:true,contextConflict:false,
   reason:'The reviewer describes a healthy amount of bass while expressing a preference for a little more. The surrounding context does not conflict.',
   atoms:[
    {start:0,end:43,text:'The reviewer finds a healthy amount of bass',status:'entailed',supportBasis:'quote',supportingSpans:[]},
    {start:44,end:77,text:'but would like a little bit more.',status:'entailed',supportBasis:'quote',supportingSpans:[]},
   ]};
  const answer={sourceHash,readComplete:true,verdicts:[verdict]};
  const {evidenceSpan}=recapEvidence(point,content,sourceHash,0);
  const validate=(value:unknown,binding?:typeof evidenceSpan)=>
   validateRecapVerification(repairRecapVerificationOffsets(value,[point]),[point],content,sourceHash,binding?[binding]:[])[0].supported;
  expect(validate(answer)).toBe(false);
  expect(validate(answer,{...evidenceSpan,start:evidenceSpan.start+1})).toBe(false);
  expect(validate(answer,evidenceSpan)).toBe(true);
  expect(validate({...answer,verdicts:[{...verdict,contextConflict:true}]},evidenceSpan)).toBe(false);
  expect(validate({...answer,verdicts:[{...verdict, atoms:[verdict.atoms[0],{...verdict.atoms[1],status:'insufficient'}]}]},evidenceSpan)).toBe(false);
  expect(validate({...answer,verdicts:[{...verdict, atoms:[verdict.atoms[0],{...verdict.atoms[1],supportBasis:'context'}]}]},evidenceSpan)).toBe(false);
  const run=vi.fn(async input=>{
   const prompt=JSON.parse(input.request.prompt);
   if(prompt.task==='recap_write_takeaways')return settled({readComplete:true,highlights:[{spanIndex:0,text}]});
   if(prompt.task==='recap_check'){
    expect(prompt.findings[0].evidenceSpan).toEqual(evidenceSpan);
    return settled(answer);
   }
   return modelResponse(input,content,[evidenceQuote]);
  });
  expect((await generateAutomaticContent(source,run)).proposal?.highlights).toEqual([point]);
 });
 it.each(['recap_select_spans', 'recap_write_takeaways'])('retries settled output capacity in %s with one slot', async stage => {
  const source = claim(), calls: KeywordLearningInput[] = [];
  const run = async (input: KeywordLearningInput) => {
   wire(input);
   const prompt = JSON.parse(input.request.prompt);
   const previous = calls.at(-1);
   calls.push(input);
   if (prompt.task === stage && !input.request.correction) return fromFailure(replay.outputCapacity as SavedFailure);
   if (input.request.correction) expect(input.request.correction).toEqual({ baseKey: previous?.request.key, errorCode: 'analysis_output_capacity' });
   return modelResponse(input, source.record.content!);
  };
  const result = await generateAutomaticContent(source, run);
  expect(result.proposal?.highlights).toEqual([makePoint(primary)]);
  expect(calls).toHaveLength(4);
 });
 it('retries malformed, settled JSON once with the same schema and cap, then reuses the exact receipts on continuation', async () => {
  expect(() => JSON.parse(replay.invalidJson.value.rawOutput)).toThrow();
  const source = claim(), cache = new Map<string, GenerationResult>(), paid: KeywordLearningInput[] = [];
  const run = async (input: KeywordLearningInput) => {
   if (cache.has(input.request.key)) return cache.get(input.request.key)!;
   wire(input); paid.push(input);
   const receipt = paid.length === 1 ? fromFailure(replay.invalidJson as SavedFailure) : modelResponse(input, source.record.content!);
   cache.set(input.request.key, receipt); return receipt;
  };
  const result = await generateAutomaticContent(source, run);
  expect(await generateAutomaticContent(source, run)).toEqual(result);
  expect(paid).toHaveLength(4);
  expect(paid[1].request).toMatchObject({ maxOutputTokens: paid[0].request.maxOutputTokens, schema: paid[0].request.schema,
   correction: { baseKey: paid[0].request.key, errorCode: 'analysis_invalid_json' } });
  expect(result.callKeys).toEqual(paid.map(input => input.request.key));
  expect(result.proposal?.highlights).toEqual([makePoint(primary), makePoint(secondary)]);
  const alwaysBad = vi.fn(async () => fromFailure(replay.invalidJson as SavedFailure));
  await expect(generateAutomaticContent(source, alwaysBad)).rejects.toThrow('analysis_invalid_json');
  expect(alwaysBad).toHaveBeenCalledTimes(2);
 });
 it('splits a settled truncated checker response into smaller, separately checked requests', async () => {
  const source = claim(), calls: KeywordLearningInput[] = [];
  const run = async (input: KeywordLearningInput) => {
   wire(input); calls.push(input);
   if (calls.length === 3) return fromFailure(replay.outputCapacity as SavedFailure);
   return modelResponse(input, source.record.content!);
  };
  const result = await generateAutomaticContent(source, run);
  expect(calls).toHaveLength(5);
  for (const shard of calls.slice(3)) {
   expect(JSON.parse(shard.request.prompt).findings).toHaveLength(1);
   expect(shard.request.correction).toEqual({baseKey: calls[2].request.key, errorCode: 'analysis_output_capacity'});
  }
  expect(result.callKeys).toHaveLength(5);
  expect(result.proposal?.highlights).toEqual([makePoint(primary), makePoint(secondary)]);
 });
 it('rechecks a single truncated finding once with a larger in-budget output limit and unchanged evidence', async () => {
  const source = claim(primary), checks: KeywordLearningInput[] = [];
  const result = await generateAutomaticContent(source, async input => {
   wire(input);
   if (input.request.role === 'checker') {
    checks.push(input);
    if (checks.length === 1) return fromFailure(replay.outputCapacity as SavedFailure);
   }
   return modelResponse(input, primary, [primary]);
  });
  expect(checks).toHaveLength(2);
  expect(checks[1].request.maxOutputTokens).toBeGreaterThan(checks[0].request.maxOutputTokens);
  expect(checks[1].request).toMatchObject({
   prompt: checks[0].request.prompt,
   schema: checks[0].request.schema,
   correction: {baseKey: checks[0].request.key, errorCode:'analysis_output_capacity'},
  });
  expect(result.proposal?.highlights).toEqual([makePoint(primary)]);
  const alwaysTruncated = vi.fn(async (input: KeywordLearningInput) => input.request.role === 'checker'
   ? fromFailure(replay.outputCapacity as SavedFailure) : modelResponse(input, primary, [primary]));
  await expect(generateAutomaticContent(source, alwaysTruncated)).rejects.toThrow('analysis_output_capacity');
  expect(alwaysTruncated.mock.calls.map(([input]) => input.request.role)).toEqual(['extractor', 'extractor', 'checker', 'checker']);
 });
 it('skips the retained oversized transcript before any draft call', async () => {
  const filler = 'A description of the lab and its ordinary work. ';
  const content = primary + ' ' + filler.repeat(replay.longRecap.chars).slice(0, replay.longRecap.chars - primary.length - tail.length - 2) + ' ' + tail;
  const source = claim(content), run = vi.fn();
  expect(content).toHaveLength(replay.longRecap.chars);
  expect(() => assertAutomaticRecapVerifierCapacity(source)).toThrow('analysis_input_limit');
  expect(automaticVideoRecapAdmission(source).admitted).toBe(false);
  await expect(generateAutomaticContent(source, run)).rejects.toThrow('automatic_video_recap_budget_insufficient');
  expect(run).not.toHaveBeenCalled();
 });
 it('reserves the full context veto before drafting one claim from a multi-window transcript', async () => {
  const content = primary + ' ' + 'ordinary material '.repeat(1580) + tail;
  const source = claim(content), drafts: Array<{start:number;text:string}> = [], vetoes: typeof drafts = [];
  const admission = automaticVideoRecapAdmission(source);
  expect(admission.admitted).toBe(true);
  expect(admission.requiredUsd).toBeLessThanOrEqual(.30);
  expect(admission.verificationUsd).toBeGreaterThan(.20);
  const calls: string[] = [];
  const result = await generateAutomaticContent(source, async input => {
   wire(input);
   const prompt = JSON.parse(input.request.prompt);
   calls.push(prompt.task);
   if (prompt.task === 'recap_select_spans') drafts.push({ start: prompt.start, text: prompt.content });
   if (prompt.task === 'recap_veto') {
    vetoes.push(prompt.sourceContext);
    const clear = prompt.findings.map((value: string) => !prompt.sourceContext.text.endsWith(tail) || value !== primary);
    return settled({ sourceHash: input.sourceHash, readComplete: true, clear });
   }
   return modelResponse(input, content, [primary, tail]);
  });
  for (const windows of [drafts, vetoes]) {
   let covered = 0;
   expect(windows.length).toBeGreaterThan(1);
   for (const window of windows) {
    expect(window.start).toBeLessThanOrEqual(covered);
    expect(content.slice(window.start, window.start + window.text.length)).toBe(window.text);
    covered = window.start + window.text.length;
   }
   expect(covered).toBe(content.length);
  }
  expect(calls.filter(task=>task==='recap_write_takeaways')).toHaveLength(1);
  expect(calls.filter(task=>task==='recap_check')).toHaveLength(1);
  expect(result.proposal?.highlights).toEqual([makePoint(tail)]);
 });
 it('recovers uniquely matching verifier offsets without modifying stored evidence', async () => {
  const source=claim();
  const run=async(input:KeywordLearningInput)=>{
   if(input.request.role==='extractor')return modelResponse(input,source.record.content!,[primary]);
   const saved=verdicts(input,source.record.content!);
   saved.verdicts[0].atoms[0].end=1;
   saved.verdicts[0].atoms[0].supportingSpans[0].start=60;
   const bytes=JSON.stringify(saved);
   const output=settled(saved);
   Object.freeze(saved.verdicts[0].atoms[0].supportingSpans[0]);
   Object.freeze(saved.verdicts[0].atoms[0]);
   receipts.push({saved,bytes});
   return output;
  };
  const receipts:Array<{saved:unknown;bytes:string}>=[];
  const result=await generateAutomaticContent(source,run);
  expect(result.proposal?.highlights).toEqual([makePoint(primary)]);
  expect(receipts.map(({saved})=>JSON.stringify(saved))).toEqual(receipts.map(({bytes})=>bytes));
 });
 it('skips before generation when the existing session cannot afford verification', async()=>{
  const run=vi.fn();
  await expect(generateAutomaticContent(claim(),run,undefined,{videoBudget:async()=>({maximumUsd:.12,maximumCalls:100})}))
   .rejects.toThrow('automatic_video_recap_budget_insufficient');
  expect(run).not.toHaveBeenCalled();
 });
 it('does not use the verification reserve on an unexpectedly expensive first draft call', async()=>{
  const source=claim();
  const run=vi.fn(async input=>({...modelResponse(input,source.record.content!),actualUsd:.10,observedUsd:.10}));
  await expect(generateAutomaticContent(source,run,undefined,{videoBudget:async()=>({maximumUsd:.20,maximumCalls:100})}))
   .rejects.toThrow('automatic_video_recap_budget_insufficient');
  expect(run).toHaveBeenCalledOnce();
 });
 it.each([
  ['ACME expects to double next year.', 'We expect to double next year.'],
  ['Demand rose for NOVA server CPUs.', 'Demand rose for nova server CPUs.'],
  ['The findings came from Vera Park.', 'The findings came from the research lead.'],
 ])('withholds names that the cited text does not establish: %s', (text,evidenceQuote)=>{
  expect(groundVideoRecapPoint({text,evidenceQuote})).toBeNull();
 });
 it.each([
  ['The petition has 9,300 current employees among its 185,000 signatories.',
   'The petition has 185,000 signatures, 9,300 of which include current employees.'],
  ['The rebate is 50 dollars.', 'The rebate is up to 50 dollars.'],
 ])('restores a dropped numeric qualification before the verifier: %s',async(text,quote)=>{
  const run=vi.fn(async input=>{
   const prompt=JSON.parse(input.request.prompt);
   if(prompt.task==='recap_write_takeaways')return settled({readComplete:true,highlights:[{spanIndex:0,text}]});
   if(prompt.task==='recap_check')expect(prompt.findings[0].text).toBe(quote);
   return modelResponse(input,quote,[quote]);
  });
  expect((await generateAutomaticContent(claim(quote),run)).proposal?.highlights).toEqual([makePoint(quote)]);
  expect(run).toHaveBeenCalledTimes(3);
 });
 it('asks the independent checker to veto a GPU judgment generalized to its maker',async()=>{
  const quote='In our GPU tests, Acme was not premium in the midrange class.';
  const content=`Acme makes GPUs and CPUs. ${quote} Its CPUs scored highly.`;
  const run=vi.fn(async input=>{
   const prompt=JSON.parse(input.request.prompt);
   if(prompt.task==='recap_write_takeaways')return settled({readComplete:true,highlights:[{spanIndex:0,text:'Acme is not premium.'}]});
   if(prompt.task==='recap_check'){
    expect(prompt.instruction).toContain('extends it to a company or wider subject');
    expect(prompt.sourceContext.text).toBe(content);
    return settled(verdicts(input,content,false));
   }
   return modelResponse(input,content,[quote]);
  });
  await expect(generateAutomaticContent(claim(content),run)).rejects.toThrow('automatic_recap_empty_requires_review');
  expect(run).toHaveBeenCalledTimes(3);
 });
 it('keeps an unresolved charge in its original reservation and sends no retry or subsequent job', async () => {
  const source = claim(), saved = replay.chargeHold;
  const store = { sync: vi.fn().mockResolvedValue({synchronized:2}), claim: vi.fn().mockResolvedValue(source), finish: vi.fn() };
  const receipt = { completed: true, errorCode: saved.errorCode, call: { state: 'unknown', actual_usd: saved.actualUsd, maximum_usd: saved.maximumUsd }, result: null };
  const handler = vi.fn(async () => Response.json(receipt, {status:202}));
  const spy = vi.spyOn(learning, 'createKeywordLearningHandler').mockReturnValue(handler);
  try {
   const result = await createAutomaticContentWorker({ env, store, call: createAutomaticLearningCaller(env, {} as never) })();
   expect(result.blocked).toBe(1);
   expect(handler).toHaveBeenCalledOnce();
   expect(store.claim).toHaveBeenCalledOnce();
   expect(store.finish).toHaveBeenCalledExactlyOnceWith(source, null, 'analysis_unknown_charge_hold');
   expect(receipt.call).toEqual({ state: 'unknown', actual_usd: null, maximum_usd: .1 });
  } finally { spy.mockRestore(); }
 });
 it('shards dense keyword checks and keeps the strongest 15 distinct source mentions', async () => {
  const names = ['Alderbox','Birchbox','Cedarbox','Dogwoodbox','Elmcrate','Fircrate','Ginkgobox','Hawthorncase','Ironwoodcase','Junipercase','Kapokcase','Larchcase','Maplecase','Nutcase','Oakcase','Pinecase','Quincecase','Redwoodcase','Sprucecase','Teakcase','Umbrellacase','Vinecase','Willowcase','Yewcase','Zebracase','Appletower','Banyantower','Citrustower','Duriantower','Eldertower','Figtower','Grapetower','Hazeltower','Ivorytower','Jacarandatower','Kiwitower','Limetower','Myrtletower'];
  const source = claim(names.join(' ') + ' ' + names.at(-1) + ' ' + names.at(-1), 'keywords');
  const checkSizes: number[] = [];
  let truncated = false;
  const result = await generateAutomaticContent(source, async input => {
   wire(input);
   if (input.request.role === 'extractor') return settled({ names: input.originalKey?.includes(':direct:') ? names.slice(0, 23) : names.slice(23), uncertainNames: [] });
   const candidates: Array<{ candidateIndex: number; name: string }> = JSON.parse(input.request.prompt.slice(input.request.prompt.lastIndexOf('\n') + 1)).candidates;
   checkSizes.push(candidates.length);
   if (!truncated) { truncated = true; return fromFailure(replay.outputCapacity as SavedFailure); }
   return settled({ readComplete: true, verdicts: candidates.map(({ candidateIndex, name }) => [candidateIndex, 0, names.includes(name) ? 0 : 1]), missingNames: [] });
  });
  expect(checkSizes.slice(0, 3)).toEqual([32, 16, 16]);
  expect(checkSizes.length).toBeGreaterThan(3);
  expect(result.proposals).toHaveLength(15);
  expect(new Set(result.proposals?.map(p => p.label)).size).toBe(15);
  expect(result.proposals?.[0].label).toBe(names.at(-1));
  expect(result.proposals?.every(proposal => names.includes(proposal.label))).toBe(true);
 });
 it('keeps only keyword labels literally present in their own original citation', async () => {
  const source = claim('Alderbox partnered with Nova\nPay for a demo.', 'keywords');
  const result = await generateAutomaticContent(source, async input => {
   wire(input);
   if (input.request.role === 'extractor') return settled({ names: ['Alderbox', 'Nova Pay'], uncertainNames: [] });
   const { candidates } = JSON.parse(input.request.prompt.slice(input.request.prompt.lastIndexOf('\n') + 1));
   expect(candidates.map(({ name }: { name: string }) => name)).toEqual(expect.arrayContaining(['Alderbox', 'Nova Pay']));
   return settled({ readComplete: true, verdicts: candidates.map(({ candidateIndex }: { candidateIndex: number }) => [candidateIndex, 0, 0]), missingNames: [] });
  });
  expect(result.proposals?.map(({ label }) => label)).toEqual(['Alderbox']);
 });
});

const retainedDirectory = process.env.THERECAP_RETAINED_FIXTURES;
describe.skipIf(!retainedDirectory)('private retained replay, local only', () => {
 it('reads the original archived transcript and saved response bytes offline', async () => {
  const load = (name: string) => JSON.parse(readFileSync(retainedDirectory + '/' + name, 'utf8'));
  const { transcript } = load('long-fixture-input.json');
  const failures = load('failure-fixture-inputs.json') as Array<{ error_code: string; actual_usd: string | null; maximum_usd: string; transcript: string; response: { rawOutput: string; finishReason: string } }>;
  const original = claim(transcript);
  const first = transcript.slice(0, 48).trim(), last = transcript.slice(-48).trim();
  expect(first).not.toBe(last);
  const output = await generateAutomaticContent(original, async input => {
   wire(input);
   return modelResponse(input, transcript, [first, last]);
  });
  expect(output.proposal?.highlights?.at(-1)?.evidenceQuote).toBe(last);
  for (const code of ['analysis_invalid_json', 'analysis_output_capacity'] as const) {
   const saved = failures.find(row => row.error_code === code)!;
   const original = claim(saved.transcript);
   const point = saved.transcript.slice(-58).trim();
   let injected = false;
   const output = await generateAutomaticContent(original, async input => {
    wire(input);
    if (!injected) { injected = true; return fromFailure({ value: saved.response, validationError: code, actualUsd: Number(saved.actual_usd) }); }
    return modelResponse(input, saved.transcript, [point]);
   });
   expect(output.proposal?.highlights).toEqual([makePoint(point)]);
  }
  expect(failures.some(row => row.error_code === replay.chargeHold.errorCode && row.actual_usd === null && Number(row.maximum_usd) === .1)).toBe(true);
 });
});

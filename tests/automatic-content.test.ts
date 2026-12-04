import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import type { SourceUpdate } from '../src/lib/types';
import { contentHash } from '../src/lib/content-processing';
import { AnalysisError, type GenerationResult } from '../netlify/functions/_shared/content-analysis-model';
import type { KeywordLearningInput } from '../netlify/functions/_shared/keyword-learning';
import * as learning from '../netlify/functions/_shared/keyword-learning';
import { withHostRuntime } from '../netlify/functions/_shared/host-runtime';
import { automaticContentRuntimeAllowed, automaticContentWorkerAuthorized, createAutomaticContentStore, createAutomaticContentWorker, createAutomaticLearningCaller, dispatchAutomaticContent,
 generateAutomaticContent as generateContent, validateAutomaticRecap, type AutomaticContentClaim } from '../netlify/functions/_shared/automatic-content';

// Historical receipt assertions still exercise the original video session path.
const generateAutomaticContent = (...[claim, call, before, options]: Parameters<typeof generateContent>) =>
 generateContent(claim, call, before, { ...options, legacyVideoSession: true });

const content='AeroBox supports C#. An ad mentions NovaPay. The final test lasted five hours.';
const record:SourceUpdate={id:'video-fixture',sourceId:'source-fixture',contributorIds:[],title:'Do not use TitleOnlyBrand',summary:'Metadata only',
 url:'https://example.com/video',publishedAt:'2026-10-29T03:00:00Z',format:'video',topics:[],brands:[],sponsors:[],references:[],insights:[],isSample:false,content,contentKind:'transcript'};
const claim=(task:'keywords'|'recap'='keywords',source=record):AutomaticContentClaim=>({task:{id:'automatic-fixture',user_id:'reader-fixture',update_id:source.id,
 content_hash:contentHash(source.content!),task,session_id:'12345678-1234-4234-8234-123456789012'},record:source,leaseToken:'lease-fixture'});
const successful=(value:unknown):GenerationResult=>({value,providerId:'fixture-provider-receipt',observedUsd:.001,actualUsd:.001});
const configuredEnv=(name:string)=>({APP_URL:'https://example.com',CONTENT_ANALYSIS_WORKER_SECRET:'s'.repeat(40)})[name];
const point={text:'The final test lasted five hours.',evidenceQuote:'The final test lasted five hours.'};
function keywordCall(input:KeywordLearningInput):GenerationResult{
 if(input.request.role==='extractor')return successful({names:['AeroBox','C#','NovaPay'],uncertainNames:[]});
 const prompt=JSON.parse(input.request.prompt.slice(input.request.prompt.lastIndexOf('\n')+1));
 return successful({readComplete:true,verdicts:prompt.candidates.map(({candidateIndex,name}:{candidateIndex:number;name:string})=>[candidateIndex,0,name==='NovaPay'?1:name==='AeroBox'?0:2]),missingNames:[]});
}
function checked(input:KeywordLearningInput,value:{readComplete:boolean;verdicts:Array<{index:number;supported:boolean;reason:unknown}>}):GenerationResult{
 const prompt=JSON.parse(input.request.prompt);
 return successful({sourceHash:prompt.sourceHash,readComplete:value.readComplete,verdicts:value.verdicts.map(raw=>{
  const rawPoint=prompt.findings[raw.index],p={...rawPoint,evidenceQuote:prompt.sourceContext.text.slice(rawPoint.evidenceSpan.start,rawPoint.evidenceSpan.end)};
  return {index:raw.index,quoteHash:createHash('sha256').update(p.evidenceQuote).digest('hex'),status:raw.supported?'entailed':'insufficient',wholeClaimSupported:raw.supported,contextConflict:false,reason:raw.reason,
   atoms:[{start:0,end:p.text.length,text:p.text,status:raw.supported?'entailed':'insufficient',supportBasis:'quote',supportingSpans:raw.supported?[{start:0,end:p.evidenceQuote.length,text:p.evidenceQuote}]:[]}]};
 })});
}
const simpleFindings=(prompt:any)=>prompt.findings.map(({evidenceSpan,...row}:any)=>({...row,evidenceQuote:prompt.sourceContext.text.slice(evidenceSpan.start,evidenceSpan.end)}));
function recapCall(input:KeywordLearningInput):GenerationResult{
 const prompt=JSON.parse(input.request.prompt);
 if(prompt.task==='recap_check')return checked(input,{readComplete:true,verdicts:prompt.findings.map(({index}:{index:number})=>({index,supported:true,reason:'The exact source quote supports the statement.'}))});
 if(prompt.task==='recap_select_spans')return successful({readComplete:true,spans:[point.evidenceQuote]});
 if(prompt.task==='recap_write_takeaways')return successful({readComplete:true,highlights:[{spanIndex:0,text:point.text}]});
 return successful({readComplete:true,highlights:[point]});
}

describe('automatic content review bridge, isolated model fixtures only',()=>{
 it('does not cite application provenance labels as original speech or caption evidence',async()=>{
  const speech='The original spoken explanation describes a ten-hour test.';
  const source:SourceUpdate={...record,format:'post',contentKind:'feed_text',content:'[Speech transcript]\n'+speech,
   contentProvenance:{version:1,provider:'apify',contract:'instagram-reel-caption-speech-v1',primaryKind:'speech_transcript',complete:false,parts:[{kind:'speech_transcript',text:speech}]}};
  const call=vi.fn(async()=>successful({readComplete:true,highlights:[{text:'The transcript contains a speech label.',evidenceQuote:'[Speech transcript]'}]}));
  await expect(generateAutomaticContent(claim('recap',source),call)).rejects.toThrow('automatic_recap_empty_requires_review');
  expect(call).toHaveBeenCalledOnce();
 });
 it('rejects changed provenance before buying a model call',async()=>{
  const source:SourceUpdate={...record,contentProvenance:{version:1,provider:'apify',contract:'instagram-caption-v1',primaryKind:'post_caption',complete:false,parts:[{kind:'post_caption',text:'This unrelated text is absent from the source.'}]}};
  const call=vi.fn();await expect(generateAutomaticContent(claim('recap',source),call)).rejects.toThrow('automatic_content_provenance_changed');expect(call).not.toHaveBeenCalled();
 });
 it('uses both current inventories and Sol checker, holding accepted and uncertain names without flooding rejected suggestions',async()=>{
  const call=vi.fn(async(input:KeywordLearningInput)=>keywordCall(input));
  const output=await generateAutomaticContent(claim(),call);
  expect(call.mock.calls.map(([input])=>input.model)).toEqual(['deepseek/deepseek-v4.1-flash-1017','deepseek/deepseek-v4.1-flash-1017','openai/gpt-6.1-sol-pro']);
  expect(call.mock.calls[1][0].request.prompt).toContain('Sweep the entire source by naming role');
  expect(output.kind).toBe('keywords');expect(output.proposals?.map(value=>value.label)).toEqual(['AeroBox','NovaPay']);
  expect(output.proposals?.every(value=>value.reason.includes('approval')||value.reason.includes('uncertain'))).toBe(true);
  expect(output.callKeys).toHaveLength(3);expect(new Set(output.callKeys).size).toBe(3);
  expect(record.topics).toEqual([]);expect(JSON.stringify(output)).not.toContain('TitleOnlyBrand');
 });
 it('reconstructs identical request keys after a worker continuation rather than authoring new paid keys',async()=>{
  const seen=new Set<string>(),actualCalls:string[]=[];
  const cached=new Map<string,GenerationResult>();
  const call=async(input:KeywordLearningInput)=>{seen.add(input.request.key);if(!cached.has(input.request.key)){actualCalls.push(input.request.key);cached.set(input.request.key,keywordCall(input));}return cached.get(input.request.key)!;};
  const first=await generateAutomaticContent(claim(),call),second=await generateAutomaticContent(claim(),call);
  expect(first).toEqual(second);expect(actualCalls).toHaveLength(3);expect(seen.size).toBe(3);
 });
 it('rejects source/hash drift before any model call',async()=>{
  const call=vi.fn(),changed={...claim(),record:{...record,content:'Changed transcript'}};
  await expect(generateAutomaticContent(changed,call)).rejects.toThrow('automatic_content_source_changed');expect(call).not.toHaveBeenCalled();
 });
 it.each([true,false])('retains a complete %s checker verdict with an overlong display explanation, still pending review',async supported=>{
  const reason='The explanation preserves the original support verdict. '.repeat(7);
  const response={readComplete:true,verdicts:[{index:0,supported,reason}]};
  const before=JSON.stringify(response);
  const call=vi.fn(async(input:KeywordLearningInput)=>input.originalKey?.endsWith(':check')?checked(input,response):recapCall(input));
  const output=await generateAutomaticContent(claim('recap'),call);
  expect(output.proposal?.highlights).toEqual([point]);expect(call).toHaveBeenCalledTimes(2);
  expect(output.reason).toContain(supported?'requires your approval':'questioned this draft');
  expect(output.reason).toContain('original responses remain saved');
  if(!supported){expect(output.reason).toContain('Point 1:');expect(output.reason).toContain('…');}
  expect(JSON.stringify(response)).toBe(before);
 });
 it.each(['',null,17])('still rejects an invalid checker explanation %s',async reason=>{
  const call=vi.fn(async(input:KeywordLearningInput)=>input.originalKey?.endsWith(':check')?checked(input,{readComplete:true,verdicts:[{index:0,supported:true,reason}]}):recapCall(input));
  await expect(generateAutomaticContent(claim('recap'),call)).rejects.toThrow('automatic_recap_invalid_check');
 });
 it('generates a source-quoted recap with a separate support check and keeps positive results pending',async()=>{
  const call=vi.fn(async(input:KeywordLearningInput)=>recapCall(input)),output=await generateAutomaticContent(claim('recap'),call);
  expect(call).toHaveBeenCalledTimes(2);expect(call.mock.calls.map(([input])=>input.model)).toEqual(['deepseek/deepseek-v4.1-flash-1017','openai/gpt-6.1-sol-pro']);
  expect(output).toMatchObject({kind:'recap',proposal:{highlights:[point]},reason:expect.stringContaining('requires your approval')});
  expect(JSON.parse(call.mock.calls[0][0].request.prompt).content).toBe(content);
  expect(simpleFindings(JSON.parse(call.mock.calls[1][0].request.prompt))).toEqual([{index:0,...point}]);
  expect(output.callKeys[0]).not.toBe(output.callKeys[1]);
 });
 it('preserves a checker-negative recap as a questioned human proposal without retrying until agreement',async()=>{
  const call=vi.fn(async(input:KeywordLearningInput)=>input.originalKey?.endsWith(':check')?checked(input,{readComplete:true,verdicts:[{index:0,supported:false,reason:'The statement needs a qualification.'}]}):recapCall(input));
  const output=await generateAutomaticContent(claim('recap'),call);
  expect(call).toHaveBeenCalledTimes(2);expect(output.proposal?.highlights).toEqual([point]);expect(output.reason).toContain('Point 1: The statement needs a qualification.');
 });
 it('withholds an invented currency while retaining a supported finding without another draft call',async()=>{
  const source={...record,content:'The company reported 16 billion in revenue. Four advertising operations were sued.'};
  const kept={text:'Four advertising operations were sued.',evidenceQuote:'Four advertising operations were sued.'};
  const call=vi.fn(async(input:KeywordLearningInput)=>input.originalKey?.endsWith(':check')?checked(input,{readComplete:true,verdicts:[{index:0,supported:true,reason:'Supported.'}]}):successful({readComplete:true,highlights:[{text:'The company reported $16 billion in revenue.',evidenceQuote:'The company reported 16 billion in revenue.'},kept]}));
  const output=await generateAutomaticContent(claim('recap',source),call);
  expect(output.proposal?.highlights).toEqual([kept]);expect(output.reason).toContain('1 draft point was withheld');expect(call).toHaveBeenCalledTimes(2);
  expect(simpleFindings(JSON.parse(call.mock.calls[1][0].request.prompt))).toEqual([{index:0,...kept}]);
 });
 it.each([['$199','199 dollars'],['€199','199 euros'],['£199','199 pounds'],['199 USD','199 US dollars']])('accepts an explicit equivalent currency %s in a spoken quote', (amount,spoken)=>{
  const quote=`The final price was ${spoken}.`,p={text:`The final price was ${amount}.`,evidenceQuote:quote};
  expect(validateAutomaticRecap({readComplete:true,highlights:[p]},quote)).toEqual([p]);
 });
 it.each(['$16 billion','16 billion USD','€16 billion','£16 billion','¥16 billion'])('rejects adding unsupported currency %s to a bare number',amount=>{
  const quote='The company reported 16 billion in revenue.';
  expect(()=>validateAutomaticRecap({readComplete:true,highlights:[{text:`The company reported ${amount} in revenue.`,evidenceQuote:quote}]},quote)).toThrow('automatic_recap_unsupported_draft');
 });
 it('preserves decimal and thousands separators instead of treating 1,5 as 15',()=>{
  const quote='The reported source figure is 1,5.';
  expect(()=>validateAutomaticRecap({readComplete:true,highlights:[{text:'The reported figure is 15.',evidenceQuote:quote}]},quote)).toThrow('automatic_recap_unsupported_draft');
  expect(validateAutomaticRecap({readComplete:true,highlights:[{text:'The reported figure is 1,5.',evidenceQuote:quote}]},quote)).toHaveLength(1);
 });
 it.each(['Audit7fox','Agent4q'])('classifies exact source-backed identifier %s without inventing a quantity',identifier=>{
  const quote='The researcher described the final test result.',source=`The researcher uses the name ${identifier}. ${quote}`;
  const p={text:`${identifier} described the final test result.`,evidenceQuote:quote};
  expect(validateAutomaticRecap({readComplete:true,highlights:[p]},source)).toEqual([p]);
 });
 it.each(['Audit8fox','Audit7foxy','audit7fox','Absent7fox','Ａudit7fox'])('does not let missing or changed identifier %s borrow an unrelated matching digit',identifier=>{
  const quote='The researcher described 7 tests and 8 results.',source=`The researcher uses the name Audit7fox. ${quote}`;
  expect(()=>validateAutomaticRecap({readComplete:true,highlights:[{text:`${identifier} described the results.`,evidenceQuote:quote}]},source)).toThrow('automatic_recap_unsupported_draft');
 });
 it.each(['The researcher described 7 test results.','The final cost was $7.'])('does not borrow a quantity from a verified named identifier in a quote: %s',text=>{
  const quote='Audit7fox discussed dollars and the final test result.',source=`The researcher uses the name Audit7fox. ${quote}`;
  expect(()=>validateAutomaticRecap({readComplete:true,highlights:[{text,evidenceQuote:quote}]},source)).toThrow('automatic_recap_unsupported_draft');
 });
 it('does not treat a verified identifier as evidence for an unsupported year',()=>{
  const quote='Audit2026fox described the final test result.',source=`The researcher uses the name Audit2026fox. ${quote}`;
  expect(()=>validateAutomaticRecap({readComplete:true,highlights:[{text:'The test happened in 2026.',evidenceQuote:quote}]},source)).toThrow('automatic_recap_unsupported_draft');
 });
 it('does not turn named-identifier digits into money through unrelated Unicode normalization in a quote',()=>{
  const quote='Audit7fox discussed dollars\u00a0and the final test result.',source=`The researcher uses the name Audit7fox. ${quote}`;
  expect(()=>validateAutomaticRecap({readComplete:true,highlights:[{text:'The final cost was $7.',evidenceQuote:quote}]},source)).toThrow('automatic_recap_unsupported_draft');
 });
 it.each(['Audit7fox\u00a0described the final test result.','The \ufb03 researcher Audit7fox described the final test result.'])('retains exact named identifiers when surrounding text normalizes: %s',quote=>{
  const source=`The researcher uses the name Audit7fox. ${quote}`,p={text:'Audit7fox described the final test result.',evidenceQuote:quote};
  expect(validateAutomaticRecap({readComplete:true,highlights:[p]},source)).toEqual([p]);
  expect(()=>validateAutomaticRecap({readComplete:true,highlights:[{text:'The report described 7 results.',evidenceQuote:quote}]},source)).toThrow('automatic_recap_unsupported_draft');
 });
 it('holds an ambiguous mixed token rather than classifying source occurrence alone as an identifier',()=>{
  const quote='The researcher described the final test result.',source=`An earlier figure was Audit7fox. ${quote}`;
  expect(()=>validateAutomaticRecap({readComplete:true,highlights:[{text:'Audit7fox described the final test result.',evidenceQuote:quote}]},source)).toThrow('automatic_recap_unsupported_draft');
 });
 it.each(['goes by Audit7fox','is named Audit7fox','is called Audit7fox','is known as Audit7fox','has the handle: Audit7fox'])('recognizes an explicit source naming cue %s',declaration=>{
  const quote='The researcher described the final test result.',source=`The researcher ${declaration}. ${quote}`,p={text:'Audit7fox described the final test result.',evidenceQuote:quote};
  expect(validateAutomaticRecap({readComplete:true,highlights:[p]},source)).toEqual([p]);
 });
 it('requires the exact case variant to occur in the source when its naming cue uses another case',()=>{
  const quote='The researcher described the final test result.',source=`The researcher goes by audit7fox. Audit7fox joined the test. ${quote}`,p={text:'Audit7fox described the final test result.',evidenceQuote:quote};
  expect(validateAutomaticRecap({readComplete:true,highlights:[p]},source)).toEqual([p]);
  expect(()=>validateAutomaticRecap({readComplete:true,highlights:[{...p,text:'AUDIT7FOX described the final test result.'}]},source)).toThrow('automatic_recap_unsupported_draft');
 });
 it.each(['Audit7cafe\u0301','Audit7cafe\u0338'])('does not let adjacent combining marks change a named identifier: %s',identifier=>{
  const quote='The researcher described 7 final test results.',source=`The researcher uses the name Audit7cafe. ${quote}`;
  expect(()=>validateAutomaticRecap({readComplete:true,highlights:[{text:`${identifier} described the final test result.`,evidenceQuote:quote}]},source)).toThrow('automatic_recap_unsupported_draft');
 });
 it.each([['\u221216','16'],['16','\u221216'],['-16','16']])('preserves a minus sign between claim %s and quote %s',(claimed,quoted)=>{
  const quote=`The reported figure was ${quoted}.`;
  expect(()=>validateAutomaticRecap({readComplete:true,highlights:[{text:`The reported figure was ${claimed}.`,evidenceQuote:quote}]},quote)).toThrow('automatic_recap_unsupported_draft');
 });
 it('recognizes equivalent explicit mathematical minus signs without rewriting source text',()=>{
  const quote='The reported figure was \u221216.',p={text:'The reported figure was -16.',evidenceQuote:quote};
  expect(validateAutomaticRecap({readComplete:true,highlights:[p]},quote)).toEqual([p]);
 });
 it.each(['\u0661\u066b\u0665','1\u066b5','1\u066c500'])('holds unsupported non-ASCII numeric form %s instead of matching its fragments',amount=>{
  const quote='The reported figures were 1, 5 and 500.';
  expect(()=>validateAutomaticRecap({readComplete:true,highlights:[{text:`The reported figure was ${amount}.`,evidenceQuote:quote}]},quote)).toThrow('automatic_recap_unsupported_draft');
 });
 it.each(['16GB','USD100','24%','1.5kg','1,500MB','1e3','1e+3','-16','Audit7kg','USD100m','v16GB','Audit1e3fox','Audit7x','Audit7th'])('does not exempt quantity/ambiguous form %s merely because it occurs elsewhere in the source',quantity=>{
  const quote='The researcher described the final test result.',source=`The earlier identifier was ${quantity}. ${quote}`;
  expect(()=>validateAutomaticRecap({readComplete:true,highlights:[{text:`The reported figure was ${quantity}.`,evidenceQuote:quote}]},source)).toThrow('automatic_recap_unsupported_draft');
 });
 it.each([['1e3','1 and 3'],['1e+3','1 and 3'],['1.5','1 and 5'],['1,500','1 and 500'],['-16','16'],['2026-11-13','2026-11-12']])('does not turn separated quote digits %s into an unsupported amount', (amount,quoted)=>{
  const quote=`The reported source figures were ${quoted}.`;
  expect(()=>validateAutomaticRecap({readComplete:true,highlights:[{text:`The reported figure was ${amount}.`,evidenceQuote:quote}]},quote)).toThrow('automatic_recap_unsupported_draft');
 });
 it.each(['16GB','24%','1.5kg','1,500MB','1e3','1e+3','-16'])('retains an exact quote-backed quantity %s',quantity=>{
  const quote=`The reported figure was ${quantity}.`,p={text:quote,evidenceQuote:quote};
  expect(validateAutomaticRecap({readComplete:true,highlights:[p]},quote)).toEqual([p]);
 });
 it('keeps source-backed identifier classification separate from quote-only attribution and immutable negative results',async()=>{
  const quote='The final test lasted five hours.',source={...record,content:`The researcher uses the name Audit7fox. ${quote}`};
  const draft={text:'Audit7fox says the final test lasted five hours.',evidenceQuote:quote};
  const negative={readComplete:true,verdicts:[{index:0,supported:false,reason:'The assigned quote does not name the speaker or say who made the claim.'}]};
  const original=JSON.stringify(negative);
  const call=vi.fn(async(input:KeywordLearningInput)=>input.originalKey?.endsWith(':check')?checked(input,negative):successful({readComplete:true,highlights:[draft]}));
  const output=await generateAutomaticContent(claim('recap',source),call);
  expect(call).toHaveBeenCalledTimes(2);expect(output.proposal?.highlights).toEqual([draft]);expect(output.reason).toContain('questioned this draft');expect(JSON.stringify(negative)).toBe(original);
  const checker=JSON.parse(call.mock.calls[1][0].request.prompt);expect(simpleFindings(checker)[0].evidenceQuote).toBe(quote);expect(checker.instruction).toContain('Context cannot replace missing support');
  const guidance=JSON.parse(call.mock.calls[0][0].request.prompt).instruction;
  expect(guidance).toContain('at most 38 words and 240 characters');expect(guidance).toContain('Count both limits');expect(guidance).toContain('named subject');expect(guidance).toContain('complete attribution and qualification');expect(guidance).toContain('do not invent a personal says/claims attribution');expect(guidance).toContain('Text outside that quote cannot provide positive support');
 });
 it('withholds an over-38-word finding without truncating it or sending it to the checker',async()=>{
  const tooLong=Array(39).fill('word').join(' '),quote='The final test lasted five hours.',source={...record,content:quote};
  const draft={readComplete:true,highlights:[{text:tooLong,evidenceQuote:quote},point]},original=JSON.stringify(draft);
  const call=vi.fn(async(input:KeywordLearningInput)=>input.originalKey?.endsWith(':check')?checked(input,{readComplete:true,verdicts:[{index:0,supported:true,reason:'Supported.'}]}):successful(draft));
  const output=await generateAutomaticContent(claim('recap',source),call);expect(call).toHaveBeenCalledTimes(2);expect(output.proposal?.highlights).toEqual([point]);expect(output.reason).toContain('1 draft point was withheld');expect(simpleFindings(JSON.parse(call.mock.calls[1][0].request.prompt))).toEqual([{index:0,...point}]);expect(JSON.stringify(draft)).toBe(original);
 });
 it('withholds a finding above240 characters without truncating even when its word count fits',async()=>{
  const tooLong='Long'.repeat(61),draft={readComplete:true,highlights:[{text:tooLong,evidenceQuote:point.evidenceQuote},point]},original=JSON.stringify(draft);
  const call=vi.fn(async(input:KeywordLearningInput)=>input.originalKey?.endsWith(':check')?checked(input,{readComplete:true,verdicts:[{index:0,supported:true,reason:'Supported.'}]}):successful(draft));
  const output=await generateAutomaticContent(claim('recap'),call);expect(call).toHaveBeenCalledTimes(2);expect(output.proposal?.highlights).toEqual([point]);expect(output.reason).toContain('1 draft point was withheld');expect(JSON.stringify(draft)).toBe(original);
 });
 it('does not infer a dollar country or mistake a weight paraphrase for currency',()=>{
  const price='The final price was 199 dollars.';
  expect(()=>validateAutomaticRecap({readComplete:true,highlights:[{text:'The final price was 199 USD.',evidenceQuote:price}]},price)).toThrow('automatic_recap_unsupported_draft');
  const pronoun='They asked viewers to send us dollars.';
  expect(()=>validateAutomaticRecap({readComplete:true,highlights:[{text:'They asked viewers to send USD.',evidenceQuote:pronoun}]},pronoun)).toThrow('automatic_recap_unsupported_draft');
  const weight='The device weighed three lbs.',p={text:'The device weighed three pounds.',evidenceQuote:weight};
  expect(validateAutomaticRecap({readComplete:true,highlights:[p]},weight)).toEqual([p]);
 });
 it('gives the checker bounded literal context for a victim/product attribution while retaining its negative verdict',async()=>{
  const quote='People asked whether the cure worked after seeing the advertisement.';
  const source={...record,content:'Ordinary opening. '.repeat(100)+'The creator does not sell that cure; scammers impersonated them. '+quote+' This was a fake advertisement. '+'Ordinary ending. '.repeat(100)};
  const draft={text:'The creator sold a cure advertised to viewers.',evidenceQuote:quote};
  const call=vi.fn(async(input:KeywordLearningInput)=>input.originalKey?.endsWith(':check')?checked(input,{readComplete:true,verdicts:[{index:0,supported:false,reason:'The surrounding source identifies a scam, not a genuine product.'}]}):successful({readComplete:true,highlights:[draft]}));
  const output=await generateAutomaticContent(claim('recap',source),call),check=JSON.parse(call.mock.calls[1][0].request.prompt);
  expect(simpleFindings(check)).toEqual([{index:0,...draft}]);expect(check.sourceContext.text).toContain('The creator does not sell that cure');
  expect(check.sourceContext.text).toBe(source.content);expect(check).not.toHaveProperty('sourceContexts');
  expect(check.instruction).toContain('Context cannot replace missing support');expect(check.sourceContext.text).not.toContain('TitleOnlyBrand');
  expect(output.reason).toContain('questioned this draft');expect(output.reason).toContain('not a genuine product');expect(call).toHaveBeenCalledTimes(2);
 });
 it('rejects an unsupported recap quote before checker inference',async()=>{
  const call=vi.fn(async()=>successful({readComplete:true,highlights:[{text:'Invented result.',evidenceQuote:'This quote never occurred in the source.'}]}));
  await expect(generateAutomaticContent(claim('recap'),call)).rejects.toThrow('automatic_recap_empty_requires_review');expect(call).toHaveBeenCalledTimes(1);
  expect(()=>validateAutomaticRecap({readComplete:true,highlights:[{text:'Invented result.',evidenceQuote:'This quote never occurred in the source.'}]},content)).toThrow('automatic_recap_unsupported_draft');
 });
 it('preserves valid distinct draft points when other paid draft quotes are unsupported, without another draft call',async()=>{
  const second={text:'AeroBox supports C#.',evidenceQuote:'AeroBox supports C#.'};
  const call=vi.fn(async(input:KeywordLearningInput)=>{
   const prompt=JSON.parse(input.request.prompt);
   if(prompt.task==='recap_check')return checked(input,{readComplete:true,verdicts:prompt.findings.map(({index}:{index:number})=>({index,supported:true,reason:'Supported by the literal quote.'}))});
   return successful({readComplete:true,highlights:[point,{text:'Invented result.',evidenceQuote:'This quote never occurred in the source.'},second,point,{text:'Invalid quote length.',evidenceQuote:'tiny'}]});
  });
  const result=await generateAutomaticContent(claim('recap'),call);
  expect(call).toHaveBeenCalledTimes(2);expect(result.proposal?.highlights).toEqual([point,second]);expect(result.reason).toContain('2 draft points were withheld');expect(result.reason).toContain('may be incomplete');
  expect(simpleFindings(JSON.parse(call.mock.calls[1][0].request.prompt))).toEqual([{index:0,...point},{index:1,...second}]);
 });
 it.each([{readComplete:false,highlights:[point]},{readComplete:true,highlights:[point],extra:true},{readComplete:true,highlights:Array(7).fill(point)}])('does not salvage points from an incomplete or malformed source envelope',async value=>{
  const call=vi.fn(async()=>successful(value));
  await expect(generateAutomaticContent(claim('recap'),call)).rejects.toThrow('automatic_recap_invalid_draft');expect(call).toHaveBeenCalledTimes(1);
 });
 it('requires distinct complete indexed checker verdicts',async()=>{
  const second={text:'AeroBox supports C#.',evidenceQuote:'AeroBox supports C#.'};
  const call=vi.fn(async(input:KeywordLearningInput)=>input.originalKey?.endsWith(':check')?checked(input,{readComplete:true,verdicts:[{index:0,supported:true,reason:'Supported'},{index:0,supported:true,reason:'Duplicate'}]}):successful({readComplete:true,highlights:[point,second]}));
  await expect(generateAutomaticContent(claim('recap'),call)).rejects.toThrow('automatic_recap_invalid_check');expect(call).toHaveBeenCalledTimes(2);
 });
 it('does not let reduction rewrite the selected finding or borrow a source-wide unrelated quote',()=>{
  expect(()=>validateAutomaticRecap({readComplete:true,highlights:[{...point,text:'The final test lasted five whole hours.'}]},content,[point])).toThrow('automatic_recap_changed_finding');
 });
 it('holds a long source before inference when complete independent verification cannot fit the per-call cap',async()=>{
  const longContent='Ordinary source sentence. '.repeat(1500),call=vi.fn();
  await expect(generateAutomaticContent(claim('recap',{...record,content:longContent}),call)).rejects.toThrow('automatic_recap_verifier_capacity');
  expect(call).not.toHaveBeenCalled();
 });
 it('does no database work or inference when the new runtime is disabled, regardless of legacy settings',async()=>{
  const store={sync:vi.fn(),claim:vi.fn(),finish:vi.fn()},call=vi.fn();
  const result=await createAutomaticContentWorker({env:name=>name==='AUTOMATIC_CONTENT_ENABLED'?'false':name==='CONTENT_ANALYSIS_ENABLED'?'true':configuredEnv(name),store,call})();
  expect(result.enabled).toBe(false);expect(store.sync).not.toHaveBeenCalled();expect(call).not.toHaveBeenCalled();
 });
 it('finishes independent source tasks into the inbox and never calls the old queue/publication functions',async()=>{
  const store={sync:vi.fn().mockResolvedValue({synchronized:2}),claim:vi.fn().mockResolvedValueOnce(claim()).mockResolvedValueOnce(claim('recap')).mockResolvedValue(null),finish:vi.fn().mockResolvedValue({reviewCount:1})};
  const call=vi.fn(async(input:KeywordLearningInput)=>input.originalKey?.startsWith('automatic-video:v1:recap:')?recapCall(input):keywordCall(input));
  const result=await createAutomaticContentWorker({env:configuredEnv,store,call,now:()=>0})();
  expect(result).toMatchObject({synchronized:2,queuedForReview:2,blocked:0});expect(store.finish).toHaveBeenCalledTimes(2);
  expect(store.finish.mock.calls.every(([,value])=>value.callKeys.length>0)).toBe(true);
 });
 it('stops on an unknown charge without a retry, preserving the task failure for the backend',async()=>{
  const store={sync:vi.fn().mockResolvedValue({synchronized:2}),claim:vi.fn().mockResolvedValue(claim()),finish:vi.fn().mockResolvedValue(null)};
  const call=vi.fn().mockRejectedValue(new AnalysisError('analysis_unknown_charge_hold'));
  const result=await createAutomaticContentWorker({env:configuredEnv,store,call,now:()=>0})();
  expect(result.blocked).toBe(1);expect(store.claim).toHaveBeenCalledTimes(1);expect(call).toHaveBeenCalledTimes(1);
  expect(store.finish).toHaveBeenCalledExactlyOnceWith(expect.anything(),null,'analysis_unknown_charge_hold');
 });
 it('yields before a new model call when the slice is short, preserving the session for later cached replay',async()=>{
  let now=0;
  const store={sync:vi.fn().mockResolvedValue({synchronized:1}),claim:vi.fn(async()=>{now=550000;return claim();}),finish:vi.fn().mockResolvedValue(null)},call=vi.fn();
  const result=await createAutomaticContentWorker({env:configuredEnv,store,call,now:()=>now})();
  expect(result.yielded).toBe(1);expect(call).not.toHaveBeenCalled();expect(store.finish).toHaveBeenCalledExactlyOnceWith(expect.anything(),null,'automatic_worker_yield');
 });
 it('uses only the dedicated private RPC interface',async()=>{
  const rpc=vi.fn().mockResolvedValue({data:null,error:null}),store=createAutomaticContentStore({rpc} as never);
  await store.claim();await store.finish(claim(),null,'analysis_budget_exhausted');
  expect(rpc.mock.calls).toEqual([['claim_automatic_content_task',{p_lease_seconds:900}],['finish_automatic_content_task',{p_task_id:'automatic-fixture',p_lease_token:'lease-fixture',p_result:null,p_error_code:'analysis_budget_exhausted'}]]);
 });
 it('skips inference for a reused review and keeps draining the queue',async()=>{
  const rpc=vi.fn().mockResolvedValueOnce({data:{synchronized:1},error:null})
   .mockResolvedValueOnce({data:{claimed:false,reusedReviewId:'existing-review'},error:null})
   .mockResolvedValueOnce({data:{claimed:false},error:null});
  const call=vi.fn();
  const result=await createAutomaticContentWorker({env:configuredEnv,store:createAutomaticContentStore({rpc} as never),call,now:()=>0})();
  expect(result).toMatchObject({synchronized:1,queuedForReview:0,blocked:0});
  expect(call).not.toHaveBeenCalled();
  expect(rpc.mock.calls.map(([name])=>name)).toEqual([
   'sync_automatic_content_tasks','claim_automatic_content_task','claim_automatic_content_task',
  ]);
 });
 it('routes native pilot work to release-bound sync and claim calls',async()=>{
  const release='a'.repeat(40);
  const rpc=vi.fn().mockResolvedValue({data:{claimed:false,synchronized:0},error:null});
  const store=createAutomaticContentStore({rpc} as never,release);
  await store.sync();
  await expect(store.claim()).resolves.toBeNull();
  expect(rpc.mock.calls).toEqual([
   ['sync_automatic_video_pilot',{p_release:release}],
   ['claim_automatic_video_pilot_task',{p_lease_seconds:900,p_release:release}],
  ]);
 });
 it('admits only the private native invocation and holds before sync if storage is unavailable',async()=>{
  const release='a'.repeat(40);
  const env=(name:string)=>name==='HOSTING_MODE'?'active':name==='RELEASE_SHA'?release:configuredEnv(name);
  const call=vi.fn(),storageAllowed=vi.fn().mockResolvedValue(false);
  const store={sync:vi.fn(),claim:vi.fn(),finish:vi.fn()};
  const worker=createAutomaticContentWorker({env,store,call,storageAllowed});
  expect(await worker()).toMatchObject({enabled:false});
  expect(storageAllowed).not.toHaveBeenCalled();
  expect(await withHostRuntime({env,automaticVideoPilotRelease:release},worker)).toMatchObject({admission:'pilot_storage_hold'});
  expect(store.sync).not.toHaveBeenCalled();
  expect(call).not.toHaveBeenCalled();
 });
 it('normalizes a native no-work claim and rejects a malformed success before a task can finish',async()=>{
  const rpc=vi.fn().mockResolvedValueOnce({data:{claimed:false},error:null}).mockResolvedValueOnce({data:{claimed:true},error:null}),store=createAutomaticContentStore({rpc} as never);
  expect(await store.claim()).toBeNull();await expect(store.claim()).rejects.toThrow('automatic_content_invalid_claim');
 });
 it.each([
  {call:{state:'unknown',actual_usd:null},completed:false,result:null},
  {call:{state:'settled',actual_usd:.001},completed:true,result:{...successful({}),actualUsd:.002}},
  {call:{state:'settled',actual_usd:.001},completed:true,result:{...successful({}),providerId:undefined}},
 ])('rejects incomplete or contradictory native settlement before accepting a generation result',async saved=>{
  const spy=vi.spyOn(learning,'createKeywordLearningHandler').mockReturnValue(async()=>Response.json(saved));
  try{
   const caller=createAutomaticLearningCaller(name=>({APP_URL:'https://example.com',CONTENT_ANALYSIS_WORKER_SECRET:'s'.repeat(40)})[name],{} as never);
   await expect(caller({} as never)).rejects.toThrow();
  }finally{spy.mockRestore();}
 });
 it('dispatches only to the configured private background route with its existing secret',async()=>{
  const fetcher=vi.fn().mockResolvedValue(new Response(null,{status:202})),env=(name:string)=>({AUTOMATIC_CONTENT_ENABLED:'true',APP_URL:'https://example.com',CONTENT_ANALYSIS_WORKER_SECRET:'s'.repeat(40)})[name];
  expect(await dispatchAutomaticContent(env,fetcher)).toEqual({dispatched:true});expect(String(fetcher.mock.calls[0][0])).toBe('https://example.com/.netlify/functions/automatic-content-worker');
  expect(fetcher.mock.calls[0][1]).toMatchObject({method:'POST',headers:{'x-content-analysis-secret':'s'.repeat(40)}});
  expect(automaticContentWorkerAuthorized(new Request('https://example.com/.netlify/functions/automatic-content-worker',{method:'POST',headers:{'x-content-analysis-secret':'s'.repeat(40)}}),env)).toBe(true);
  expect(automaticContentWorkerAuthorized(new Request('https://preview.example.com/.netlify/functions/automatic-content-worker',{method:'POST',headers:{'x-content-analysis-secret':'s'.repeat(40)}}),env)).toBe(false);
 });
 it('does not dispatch while disabled or with missing private authentication',async()=>{
  const fetcher=vi.fn();expect(await dispatchAutomaticContent(name=>name==='AUTOMATIC_CONTENT_ENABLED'?'false':configuredEnv(name),fetcher)).toEqual({dispatched:false});expect(fetcher).not.toHaveBeenCalled();
  expect(await dispatchAutomaticContent(()=>undefined,fetcher)).toEqual({dispatched:false});expect(fetcher).not.toHaveBeenCalled();
 });
 it('allows dispatch without an extra enable variable while still requiring database opt-in for any model call',async()=>{
  expect(automaticContentRuntimeAllowed(()=>undefined)).toBe(true);expect(automaticContentRuntimeAllowed(()=> 'false')).toBe(false);
  const store={sync:vi.fn().mockResolvedValue({synchronized:0}),claim:vi.fn().mockResolvedValue(null),finish:vi.fn()},call=vi.fn();
  const result=await createAutomaticContentWorker({env:configuredEnv,store,call,now:()=>0})();
  expect(result.enabled).toBe(true);expect(store.sync).toHaveBeenCalledTimes(1);expect(store.claim).toHaveBeenCalledTimes(1);expect(call).not.toHaveBeenCalled();
 });
 it('does not initialize database resources when app/private-worker configuration is absent',async()=>{
  const store={sync:vi.fn(),claim:vi.fn(),finish:vi.fn()},call=vi.fn();
  expect((await createAutomaticContentWorker({env:()=>undefined,store,call})()).enabled).toBe(false);expect(store.sync).not.toHaveBeenCalled();expect(call).not.toHaveBeenCalled();
 });
});

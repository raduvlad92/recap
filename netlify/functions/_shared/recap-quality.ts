import { createHash } from 'node:crypto';
import { contentHash } from '../../../src/lib/content-processing';
import type { SourceUpdate } from '../../../src/lib/types';
import { AnalysisError } from './content-analysis-model';
import { planKeywordProductionChunks } from './keyword-production';

export const RECAP_QUALITY_CONTRACT = 'automatic-recap-atomic-v2';
export const RECAP_GENERATED_POINT_CHARACTERS = 240;
export interface RecapPoint { text:string; evidenceQuote:string }
export interface RecapEvidenceSpan { unit:'utf16'; start:number; end:number; quoteHash:string; passageId:string }
export interface RecapCorrectionAdmission { sourceHash:string; contractVersion:typeof RECAP_QUALITY_CONTRACT; remainingUsd:number; remainingCalls:number; completedStages?:string[] }
export interface VideoRecapBudget { maximumUsd:number; maximumCalls:number; focused?:boolean }
export interface RecapQualityOptions { legacyVideoSession?:boolean; combinedVideoKeywords?:boolean; scoredVideoKeywords?:boolean; publishCheckedRecaps?:boolean; baseAdmission?:()=>Promise<RecapCorrectionAdmission|null>; correctionAdmission?:()=>Promise<RecapCorrectionAdmission|null>; videoBudget?:()=>Promise<VideoRecapBudget|null> }
export interface RecapVerdict { index:number; supported:boolean; reason:string; status:'entailed'|'contradicted'|'insufficient' }
const fail=():never=>{throw new AnalysisError('automatic_recap_invalid_check');};
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,keys:string[])=>Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const status=(v:unknown):v is RecapVerdict['status']=>v==='entailed'||v==='contradicted'||v==='insufficient';
const integer=(v:unknown):v is number=>Number.isSafeInteger(v);
const hash=(v:string)=>createHash('sha256').update(v).digest('hex');

/** Worst-case selection count is known before spending, even though drafts may
 * contain fewer findings. This is a bounded call plan, not a price estimate. */
export function planAutomaticRecap(record:SourceUpdate) {
 const chunks=planKeywordProductionChunks(record,'context-roles-v2');
 let findings=chunks.length*6,selectionCalls=0;
 while(findings>6){let remaining=0;for(let i=0;i<findings;i+=24){const group=Math.min(24,findings-i);if(group>6)selectionCalls++;remaining+=Math.min(6,group);}findings=remaining;}
 return {contractVersion:RECAP_QUALITY_CONTRACT,sourceHash:contentHash(record.content!),chunkCount:chunks.length,
  generationMaximumCalls:chunks.length+selectionCalls,verificationCalls:1,baseMaximumCalls:chunks.length+selectionCalls+1,
  correctionMaximumCalls:2,maximumCalls:chunks.length+selectionCalls+3,maximumPerCallUsd:.10,pointMaximumCharacters:RECAP_GENERATED_POINT_CHARACTERS};
}

/** UTF-16 offsets bind exact text (the same offsets as String.slice). Stable
 * passage IDs prevent context from being substituted for a support quote. */
export function recapEvidence(point:RecapPoint,content:string,sourceHash:string,index:number){
 const start=content.indexOf(point.evidenceQuote);if(start<0||contentHash(content)!==sourceHash)return fail();
 const end=start+point.evidenceQuote.length,quoteHash=hash(point.evidenceQuote);
 const evidenceSpan:RecapEvidenceSpan={unit:'utf16',start,end,quoteHash,passageId:hash(sourceHash+':'+start+':'+end+':'+quoteHash)};
 return {index,...point,evidenceSpan};
}

export function recapVerificationSchema(count:number){
 const span={type:'object',additionalProperties:false,required:['start','end','text'],properties:{start:{type:'integer',minimum:0},end:{type:'integer',minimum:1},text:{type:'string',minLength:1,maxLength:1000}}};
 const atom={type:'object',additionalProperties:false,required:['start','end','text','status','supportBasis','supportingSpans'],properties:{start:{type:'integer',minimum:0},end:{type:'integer',minimum:1},text:{type:'string',minLength:1,maxLength:500},status:{type:'string',enum:['entailed','contradicted','insufficient']},supportBasis:{type:'string',enum:['quote','context','unknown']},supportingSpans:{type:'array',maxItems:8,items:span}}};
 return {type:'object',additionalProperties:false,required:['sourceHash','readComplete','verdicts'],properties:{sourceHash:{type:'string',pattern:'^[a-f0-9]{64}$'},readComplete:{type:'boolean',const:true},verdicts:{type:'array',minItems:count,maxItems:count,items:{type:'object',additionalProperties:false,required:['index','quoteHash','status','wholeClaimSupported','contextConflict','reason','atoms'],properties:{index:{type:'integer',minimum:0,maximum:count-1},quoteHash:{type:'string',pattern:'^[a-f0-9]{64}$'},status:{type:'string',enum:['entailed','contradicted','insufficient']},wholeClaimSupported:{type:'boolean'},contextConflict:{type:'boolean'},reason:{type:'string',minLength:1,maxLength:1000},atoms:{type:'array',minItems:1,maxItems:12,items:atom}}}}}};
}

/** This checks binding, complete claim coverage and quote-only supporting
 * spans. Entailment itself remains an independent model judgment, never proof
 * of external truth or owner publication approval. Any negative atom wins. */
export function validateRecapVerification(value:unknown,points:RecapPoint[],content:string,sourceHash:string,bindings?:readonly (RecapEvidenceSpan|undefined)[]):RecapVerdict[]{
 if(contentHash(content)!==sourceHash||!object(value)||!exact(value,['sourceHash','readComplete','verdicts'])||value.sourceHash!==sourceHash||value.readComplete!==true||!Array.isArray(value.verdicts)||value.verdicts.length!==points.length)return fail();
 const seen=new Set<number>();
 return value.verdicts.map(raw=>{
  if(!object(raw)||!exact(raw,['index','quoteHash','status','wholeClaimSupported','contextConflict','reason','atoms'])||!integer(raw.index)||raw.index<0||raw.index>=points.length||seen.has(raw.index)||!status(raw.status)||typeof raw.wholeClaimSupported!=='boolean'||typeof raw.contextConflict!=='boolean'||typeof raw.reason!=='string'||!raw.reason.trim()||raw.reason.length>4000||!Array.isArray(raw.atoms)||raw.atoms.length<1||raw.atoms.length>12)return fail();
  seen.add(raw.index);const point=points[raw.index],quote=point.evidenceQuote;
  if(!content.includes(quote)||raw.quoteHash!==hash(quote))return fail();
  // A caller-supplied passage is evidence only after binding it to this
  // quote, source revision and exact UTF-16 offsets. The checker still has
  // to entail every atom from that quote and clear the context veto.
  const binding=bindings?.[raw.index];
  const quoteBound=!!binding&&binding.unit==='utf16'&&integer(binding.start)&&integer(binding.end)
   &&binding.start>=0&&binding.end>binding.start&&binding.end===binding.start+quote.length&&content.slice(binding.start,binding.end)===quote
   &&binding.quoteHash===raw.quoteHash&&binding.passageId===hash(sourceHash+':'+binding.start+':'+binding.end+':'+raw.quoteHash);
  const covered=new Uint8Array(point.text.length);let entailed=true,contradicted=raw.status==='contradicted';
  for(const atom of raw.atoms){
   if(!object(atom)||!exact(atom,['start','end','text','status','supportBasis','supportingSpans'])||!integer(atom.start)||!integer(atom.end)||atom.start<0||atom.end<=atom.start||atom.end>point.text.length||atom.text!==point.text.slice(atom.start,atom.end)||!status(atom.status)||!['quote','context','unknown'].includes(String(atom.supportBasis))||!Array.isArray(atom.supportingSpans)||atom.supportingSpans.length>8)return fail();
   covered.fill(1,atom.start,atom.end);if(atom.status==='contradicted')contradicted=true;
   if(atom.status!=='entailed'||atom.supportBasis!=='quote'||(!atom.supportingSpans.length&&!quoteBound))entailed=false;
   const spans=new Set<string>();
   for(const span of atom.supportingSpans){
    if(!object(span)||!exact(span,['start','end','text'])||!integer(span.start)||!integer(span.end)||span.start<0||span.end<=span.start||span.end>quote.length||span.text!==quote.slice(span.start,span.end)||spans.has(span.start+':'+span.end))return fail();
    spans.add(span.start+':'+span.end);
   }
  }
  // Every letter/number must belong to an atom. An overall positive cannot
  // hide an unsupported second clause or omit an inconvenient qualifier.
  let offset=0;for(const character of point.text){if(/[\p{L}\p{N}]/u.test(character)&&!covered.slice(offset,offset+character.length).every(Boolean))entailed=false;offset+=character.length;}
  const supported=raw.status==='entailed'&&raw.wholeClaimSupported&&!raw.contextConflict&&entailed;
  return {index:raw.index,supported,status:supported?'entailed':contradicted?'contradicted':'insufficient',reason:(!supported&&raw.wholeClaimSupported?'Quote-only atomic support was incomplete or contradicted; the overall positive was rejected. ':'')+raw.reason.trim()};
 });
}

/** Recover a mistyped offset only when its exact, unchanged text identifies a
 * single span in the correct claim or quote. The stored receipt is untouched. */
export function repairRecapVerificationOffsets(value:unknown,points:RecapPoint[]):unknown {
 const bound=(span:Record<string,unknown>,source:string)=>{
  if(typeof span.text!=='string'||!span.text)return span;
  if(integer(span.start)&&integer(span.end)&&span.start>=0&&span.end===span.start+span.text.length&&source.slice(span.start,span.end)===span.text)return span;
  const start=source.indexOf(span.text);
  return start<0||source.indexOf(span.text,start+1)!==-1?span:{...span,start,end:start+span.text.length};
 };
 if(!object(value)||!Array.isArray(value.verdicts))return value;
 return {...value,verdicts:value.verdicts.map(verdict=>{
  if(!object(verdict)||!integer(verdict.index)||verdict.index<0||verdict.index>=points.length||!Array.isArray(verdict.atoms))return verdict;
  const point=points[verdict.index];
  return {...verdict,atoms:verdict.atoms.map(atom=>{
   if(!object(atom)||!Array.isArray(atom.supportingSpans))return atom;
   return {...bound(atom,point.text),supportingSpans:atom.supportingSpans.map(span=>object(span)?bound(span,point.evidenceQuote):span)};
  })};
 })};
}

export function correctionAdmitted(scope:RecapCorrectionAdmission|null|undefined,sourceHash:string):boolean {
 const completed=new Set(scope?.completedStages?.filter(stage=>stage==='correct:1'||stage==='recheck:1'));
 const required=2-completed.size;
 return !!scope&&scope.sourceHash===sourceHash&&scope.contractVersion===RECAP_QUALITY_CONTRACT&&Number.isSafeInteger(scope.remainingCalls)&&scope.remainingCalls>=required&&Number.isFinite(scope.remainingUsd)&&scope.remainingUsd>=required/10;
}

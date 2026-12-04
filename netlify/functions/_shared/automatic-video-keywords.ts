import type { SourceUpdate } from '../../../src/lib/types';
import { AnalysisError, type GenerationRequest } from './content-analysis-model';
import type { KeywordLearningInput } from './keyword-learning';
import { bindVideoCall, runVideoCall, SettledVideoOutputError, videoRecovery, type VideoGeneration } from './automatic-video-calls';
import { planKeywordProductionChunks, keywordProductionExtractionCalls, keywordProductionCheckerCall, finalizeKeywordProductionChunk,
 mergeKeywordProductionChunks, videoKeywordCandidateCount, videoKeywordCandidateNames, videoKeywordBatchedChecker, videoKeywordBatchVerdicts,
 scoredVideoKeywordBatchVerdicts, KEYWORD_PRODUCTION_CHECKER_MODEL } from './keyword-production';
import { createKeywordProductionOccurrenceFinder } from './keyword-production-occurrences';

const profile = 'context-roles-v2';
const batchSize = 32;
const combinedSize = 56;
export const VIDEO_KEYWORD_BATCH_PLAN = 'keywords:combined-v1:';
export const VIDEO_KEYWORD_SCORED_PLAN = 'keywords:scored-v1:';

function inventoryRequest(request: GenerationRequest, names: number, uncertain: number): GenerationRequest {
 const schema = request.schema as { properties: Record<'names' | 'uncertainNames', Record<string, unknown>> };
 const marker = '\nTRANSCRIPT DATA\n', at = request.prompt.lastIndexOf(marker);
 const instructions = request.prompt.slice(0, at)
  .replace('build a complete literal name inventory', 'identify useful literal names')
  .replace('Find EVERY explicitly named identity', 'Find the most specific useful named identities')
  .replace('Include a name even if it appears once. No importance, frequency or top-N filter.', 'Include a name that appears once when it helps describe the video.')
  .replace('Return all names, without truncation.', 'Prioritize names by relevance to what the creator discusses.');
 return { ...request, prompt: instructions + '\nReturn at most ' + names + ' names and ' + uncertain + ' uncertainNames.' + request.prompt.slice(at),
  schema: { ...schema, properties: {
   names: { ...schema.properties.names, maxItems: names },
   uncertainNames: { ...schema.properties.uncertainNames, maxItems: uncertain },
  } },
 };
}

export async function videoKeywordOutput(record: SourceUpdate, scope: Pick<KeywordLearningInput, 'sessionId' | 'sourceOrdinal' | 'sourceHash'>, run: VideoGeneration, combined=false, scored=false) {
 const chunks=planKeywordProductionChunks(record,profile);
 const results = [];
 const drafts=[];
 const useCombinedChecker=combined||scored;
 const plan = scored ? VIDEO_KEYWORD_SCORED_PLAN : combined ? VIDEO_KEYWORD_BATCH_PLAN : 'keywords:';
 let confidence: Map<string,number> | undefined;
 for (const chunk of chunks) {
  const extract = async (step: ReturnType<typeof keywordProductionExtractionCalls>[number]) => {
   const stage = plan + step.step + ':' + chunk.index;
   const input = bindVideoCall(scope, stage, step.model, inventoryRequest(step.request, 30, 8));
   let result;
   let names = 30, uncertain = 8;
   try { result = await runVideoCall(input, run); }
   catch (error) {
    if (!(error instanceof SettledVideoOutputError) || error.failure !== 'analysis_output_capacity') throw error;
    names = 12; uncertain = 4;
    result = await runVideoCall(videoRecovery(error, input, stage + ':small', inventoryRequest(step.request, names, uncertain)), run);
   }
   const value = result.value as { names?: unknown; uncertainNames?: unknown } | null;
   if (!Array.isArray(value?.names) || value.names.length > names || !Array.isArray(value.uncertainNames) || value.uncertainNames.length > uncertain) {
    throw new AnalysisError('automatic_keyword_invalid_result');
   }
   return value;
  };
  const [directCall, roleCall] = keywordProductionExtractionCalls(record, chunk, undefined, profile);
  const values = { direct: await extract(directCall), type_sweep: await extract(roleCall) };
  if(useCombinedChecker){
   drafts.push({chunk,values,names:videoKeywordCandidateNames(chunk,values)});
   continue;
  }
  const count = videoKeywordCandidateCount(chunk, values);
  const verify = async (start: number, size: number, parent?: SettledVideoOutputError): Promise<number[][]> => {
   const batch = keywordProductionCheckerCall(record, chunk, values, 'standard', undefined, profile, { start, size });
   const stage = 'keywords:check:' + chunk.index + ':' + start + ':' + size;
   const input = bindVideoCall(scope, stage, batch.model, batch.request);
   try {
    const result = await runVideoCall(parent ? videoRecovery(parent, input, stage) : input, run);
    return videoKeywordBatchVerdicts(result.value, size, start);
   } catch (error) {
    if (!(error instanceof SettledVideoOutputError) || error.failure !== 'analysis_output_capacity' || parent || size < 2) throw error;
    const half = Math.ceil(size / 2);
    return [...await verify(start, half, error), ...await verify(start + half, size - half, error)];
   }
  };
  const verdicts = [];
  for (let start = 0; start < count; start += batchSize) {
   verdicts.push(...await verify(start, Math.min(batchSize, count - start)));
  }
  results.push(finalizeKeywordProductionChunk(record, chunk, { ...values, checker: { readComplete: true, verdicts, missingNames: [] } }, 'standard', undefined, profile));
 }
 if(useCombinedChecker){
  const content=record.content!;
  const occurrences=createKeywordProductionOccurrenceFinder(content);
  const ranked=[...new Set(drafts.flatMap(draft=>draft.names))].map(name=>({name,spans:occurrences(name)}))
   .filter(row=>row.spans.length)
   .sort((a,b)=>b.spans.length-a.spans.length||a.spans[0].start-b.spans[0].start)
   .slice(0,combinedSize);
  if(!ranked.length)throw new AnalysisError('empty_keyword_inventory_requires_manual_review');
  const passages=ranked.flatMap(({spans})=>spans.slice(0,2).map(({start,end})=>({
   start:Math.max(0,start-85), end:Math.min(content.length,end+85),
  }))).sort((a,b)=>a.start-b.start);
  const merged:Array<{start:number;end:number}>=[];
  for(const passage of passages){
   const previous=merged.at(-1);
   if(previous&&passage.start<=previous.end)previous.end=Math.max(previous.end,passage.end);
   else merged.push(passage);
  }
  const evidence=merged.map(({start,end})=>{
   // Keep literal passages even when a window edge crosses a surrogate pair.
   if(content.charCodeAt(start)>=0xDC00&&content.charCodeAt(start)<=0xDFFF)start--;
   if(content.charCodeAt(end)>=0xDC00&&content.charCodeAt(end)<=0xDFFF)end++;
   return content.slice(start,end);
  }).join('\n[… omitted transcript text …]\n');
  const names=ranked.map(row=>row.name);
  const request=videoKeywordBatchedChecker(evidence,names,scored);
  const input=bindVideoCall(scope,plan+'check',KEYWORD_PRODUCTION_CHECKER_MODEL,request);
  const result=await runVideoCall(input,run);
  const scoredResult=scored?scoredVideoKeywordBatchVerdicts(result.value,names):undefined;
  confidence=scoredResult?.confidence;
  const checked=new Map((scoredResult?.verdicts??videoKeywordBatchVerdicts(result.value,names.length,0))
   .map(([index,kind,disposition])=>[names[index],[kind,disposition]]));
  for(const {chunk,values,names:proposed} of drafts){
   const eligible=proposed.filter(name=>checked.has(name));
   const verdicts=eligible.map((name,index)=>[index,...checked.get(name)!]);
   results.push(finalizeKeywordProductionChunk(record,chunk,{...values,checker:{readComplete:true,verdicts,missingNames:[]}},
    'standard',undefined,profile,new Set(eligible)));
  }
 }
 return {output:mergeKeywordProductionChunks(record, results, profile),confidence};
}

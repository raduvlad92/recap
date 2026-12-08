import {describe,it,expect,vi} from 'vitest';
import {analysisLimits,createOpenAIAnalysisGenerator,type OpenAIClientFactory} from '../netlify/functions/_shared/content-analysis-model';
const config:Record<string,string>={CONTENT_ANALYSIS_MODEL:'reviewed-model',CONTENT_ANALYSIS_PRICE_MODEL:'reviewed-model',CONTENT_ANALYSIS_PRICING_VERIFIED:'true',CONTENT_ANALYSIS_PRICING_VERSION:'official-2026-10-24',CONTENT_ANALYSIS_CHUNK_CHARS:'12000',CONTENT_ANALYSIS_MAX_CHUNKS:'30',CONTENT_ANALYSIS_MAX_SOURCE_CHARS:'200000',CONTENT_ANALYSIS_MAX_OUTPUT_TOKENS:'4000',CONTENT_ANALYSIS_INPUT_USD_PER_MILLION:'.2',CONTENT_ANALYSIS_OUTPUT_USD_PER_MILLION:'1.2',CONTENT_ANALYSIS_CACHED_INPUT_USD_PER_MILLION:'.02',CONTENT_ANALYSIS_CACHE_WRITE_APPLIES:'false',CONTENT_ANALYSIS_MAX_CALL_USD:'.02',OPENAI_API_KEY:'test-only-private-key',CONTENT_ANALYSIS_REASONING_EFFORT:'none'};
const env=(patch:Record<string,string|undefined>={})=>(name:string)=>({...config,...patch})[name];
describe('official OpenAI adapter with injected factory, no external calls',()=>{
 it('refuses direct OpenAI and gateway routes: AI inside the app goes through OpenRouter only',()=>{
  const factory=vi.fn();
  for(const route of [undefined,'direct','netlify'])
   expect(()=>createOpenAIAnalysisGenerator(env({CONTENT_ANALYSIS_ROUTE:route}),factory as unknown as OpenAIClientFactory)).toThrow('analysis_provider_not_verified');
  expect(factory).not.toHaveBeenCalled();
  expect(()=>analysisLimits(env({CONTENT_ANALYSIS_PRICE_MODEL:'other-model'}))).toThrow('analysis_pricing_not_verified');
 });
 it.each(['0','-1','NaN','Infinity','',undefined])('rejects nonpositive or unknown token pricing %s',value=>expect(()=>analysisLimits(env({CONTENT_ANALYSIS_INPUT_USD_PER_MILLION:value}))).toThrow());
});

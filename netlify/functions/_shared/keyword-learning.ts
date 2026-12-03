import { monthlyBudgetDenied } from './monthly-provider-budget';
import { monthlyProviderBudgetExhausted } from '../../../src/lib/monthly-provider-budget';
import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { database, requireAdmin } from './admin-data';
import { analysisWorkerAuthorized, analysisRequestHash } from './content-analysis';
import { analysisRuntimeEnv, VIDEO_CALL_PREFIX } from './content-analysis-runtime';
import { analysisExecutionIdentity, analysisLimits, conservativeCallUsd, createGatewayGenerator, createOpenRouterAnalysisGenerator, AnalysisError, type AnalysisGenerator, type GenerationRequest, type GenerationResult } from './content-analysis-model';
import { ANALYSIS_MODEL_IDS } from '../../../src/lib/analysis-settings-types';
import { CollectionError, errorResponse, json, readTextLimited, runtimeEnv, type Env } from './security';

type Database=ReturnType<typeof database>;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i,DIGEST=/^[a-f0-9]{64}$/;
export const KEYWORD_LEARNING_KEY=/^keyword-learning:v1:[A-Za-z0-9._:-]{1,120}$/;
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const fail=(code:string,status=400):never=>{throw new CollectionError(status,code,'The private keyword evaluation could not proceed.');};
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
/** CONTEXT is a Netlify build setting, not a reliable function-runtime value.
 * Bind this endpoint to the configured HTTPS app origin instead. Authentication
 * and the finite released database session independently remain mandatory. */
function configuredAppRequest(request:Request,env:Env):boolean {
 const configured=env('APP_URL');
 if(!configured)return false;
 try{
  const app=new URL(configured),actual=new URL(request.url),host=app.hostname.toLowerCase();
  return app.protocol==='https:'&&!app.username&&!app.password&&!app.search&&!app.hash
   &&(!app.port||app.port==='443')&&host.includes('.')&&!isIP(host.replace(/^\[|\]$/g,''))
   &&!/(?:^|\.)(?:localhost|local|internal)$/.test(host)&&actual.origin===app.origin;
 }catch{return false;}
}
export interface KeywordLearningInput {
 action:'generate'|'preflight';sessionId:string;sourceOrdinal:number;sourceHash:string;model:string;request:GenerationRequest;originalKey?:string;
}
/** Namespaced keys identify an evaluation request; its full prompt/source/model
 * binding is independently hashed and stored before the provider is called. */
export function parseKeywordLearningInput(body:unknown):KeywordLearningInput {
 if(!object(body)||Object.keys(body).some(k=>!['action','sessionId','sourceOrdinal','sourceHash','model','request','originalKey'].includes(k))
  ||!['generate','preflight'].includes(String(body.action))||typeof body.sessionId!=='string'||!UUID.test(body.sessionId)
  ||!Number.isSafeInteger(body.sourceOrdinal)||(body.sourceOrdinal as number)<1||(body.sourceOrdinal as number)>1000
  ||typeof body.sourceHash!=='string'||!DIGEST.test(body.sourceHash)||typeof body.model!=='string'||!(ANALYSIS_MODEL_IDS as readonly string[]).includes(body.model)
  ||!object(body.request))return fail('keyword_learning_invalid_input');
 const r=body.request;
 if(Object.keys(r).some(k=>!['role','key','system','prompt','schema','maxOutputTokens','correction'].includes(k))
  ||!['extractor','checker'].includes(String(r.role))||typeof r.key!=='string'||!KEYWORD_LEARNING_KEY.test(r.key)
  ||typeof r.system!=='string'||!r.system.trim()||r.system.length>30000||typeof r.prompt!=='string'||!r.prompt.trim()||r.prompt.length>100000
  ||!object(r.schema)||JSON.stringify(r.schema).length>60000||!Number.isSafeInteger(r.maxOutputTokens)||(r.maxOutputTokens as number)<1||(r.maxOutputTokens as number)>8192
  ||(body.originalKey!==undefined&&(typeof body.originalKey!=='string'||body.originalKey.length>160)))return fail('keyword_learning_invalid_input');
 if(r.correction!==undefined&&(!object(r.correction)||Object.keys(r.correction).some(k=>!['baseKey','errorCode'].includes(k))
  ||typeof r.correction.baseKey!=='string'||r.correction.baseKey.length>160||typeof r.correction.errorCode!=='string'||!/^[a-z][a-z0-9_]{0,79}$/.test(r.correction.errorCode)))return fail('keyword_learning_invalid_input');
 return body as unknown as KeywordLearningInput;
}
function unwrap<T>(result:{data:T;error:{code?:string}|null}):T {
 if(result.error){const code=result.error.code;if(monthlyBudgetDenied(result.error))return fail(monthlyProviderBudgetExhausted,402);
  if(code==='PT507')return fail('automatic_worker_yield',503);
  return fail(code==='PT402'?'analysis_budget_exhausted':code==='PT429'?'analysis_daily_budget_exhausted':code==='PT409'?'keyword_learning_state_conflict':code==='PT403'?'keyword_learning_not_released':'keyword_learning_storage_unavailable',code==='PT402'?402:code==='PT429'?429:code==='PT409'?409:code==='PT403'?403:502);}
 return result.data;
}
const transientStorageCodes = new Set(['', '40001', '57014', 'PGRST000', 'PGRST001', 'PGRST002', 'PGRST003']);
const transientStorage = (error: { code?: string } | null) => !!error && transientStorageCodes.has(error.code ?? '');

/** Reissue one identical read, reservation or settlement after an infrastructure
 * error. The database's request key and immutable receipt prevent a second
 * provider launch in the previously reserved or settled cases. */
export async function retryVideoLearningStorage<T extends { error: { code?: string } | null }>(
  run: () => PromiseLike<T>, video: boolean,
): Promise<T> {
  const first = await run();
  if (video && transientStorage(first.error)) return run();
  return first;
}

async function sourceFor(db:Database,input:KeywordLearningInput):Promise<void> {
 const video=input.originalKey?.startsWith(VIDEO_CALL_PREFIX)===true;
 const s=unwrap(await retryVideoLearningStorage(() => db.from('keyword_learning_sessions').select('user_id,state,expires_at,sources,models').eq('id',input.sessionId).single(),video));
 if(!s||s.state!=='released'||typeof s.user_id!=='string'||Date.parse(s.expires_at)<=Date.now()||!Array.isArray(s.models)||!s.models.includes(input.model)||!Array.isArray(s.sources))return fail('keyword_learning_not_released',403);
 const source=s.sources.find((x:Record<string,unknown>)=>x.ordinal===input.sourceOrdinal&&x.sourceHash===input.sourceHash);
 if(!source||typeof source.updateId!=='string')return fail('keyword_learning_source_changed',409);
 const row=unwrap(await retryVideoLearningStorage(() => db.from('reader_source_updates').select('record').eq('user_id',s.user_id).eq('id',source.updateId).single(),video));
 if(!row||typeof row.record?.content!=='string'||hash(row.record.content)!==input.sourceHash)return fail('keyword_learning_source_changed',409);
}
interface Reservation {claimed:boolean;call:{id:string;lease_token:string;state:string;actual_usd:number|string|null;observed_usd:number|string|null;maximum_usd:number|string};result:GenerationResult|null;errorCode:string|null;requestHash:string;completed?:boolean}
interface Dependencies {env:Env;db:()=>Database;authorize:typeof requireAdmin;workerAuthorized:typeof analysisWorkerAuthorized;generator:(env:Env)=>AnalysisGenerator}
const response=(value:unknown,status=200)=>{const r=json(value,status);r.headers.set('x-robots-tag','noindex, nofollow');return r;};
/** Deliberately separate from production queue flags. Only a manually released,
 * finite private session authorizes inference, while the shared durable ledger
 * still enforces all aggregate/day/owner/per-call monetary ceilings. */
export function createKeywordLearningHandler(overrides:Partial<Dependencies>={},options:{generateOnly?:boolean;generationTimeoutMs?:number}={}) {
 if(options.generationTimeoutMs!==undefined&&(!options.generateOnly||!Number.isSafeInteger(options.generationTimeoutMs)||options.generationTimeoutMs<1||options.generationTimeoutMs>120000))throw new AnalysisError('analysis_configuration_required');
 const generator=(env:Env)=>options.generationTimeoutMs===undefined?createGatewayGenerator(env):createOpenRouterAnalysisGenerator(env,undefined,{timeoutMs:options.generationTimeoutMs});
 const deps:Dependencies={env:runtimeEnv,db:()=>database(overrides.env||runtimeEnv),authorize:requireAdmin,workerAuthorized:analysisWorkerAuthorized,generator,...overrides};
 return async(request:Request):Promise<Response>=>{
  try {
   if(request.method!=='POST')return response({error:{code:'method_not_allowed'}},405);
   if(!deps.workerAuthorized(request,deps.env))await deps.authorize(request,deps.env);
   if(!configuredAppRequest(request,deps.env))return fail('keyword_learning_production_required',403);
   if(!request.headers.get('content-type')?.includes('application/json'))return fail('json_required',415);
   let body:unknown;try{body=JSON.parse(await readTextLimited(new Response(request.body),220000));}catch(error){if(error instanceof CollectionError)throw error;return fail('keyword_learning_invalid_input');}
   if(options.generateOnly&&(!object(body)||body.action!=='generate'))return fail('keyword_learning_invalid_input');
   const db=deps.db();
   if(object(body)&&body.action==='read'){
    if(Object.keys(body).some(k=>!['action','sessionId','callKey'].includes(k))||typeof body.sessionId!=='string'||!UUID.test(body.sessionId)||typeof body.callKey!=='string'||!KEYWORD_LEARNING_KEY.test(body.callKey))return fail('keyword_learning_invalid_input');
    return response(unwrap(await db.rpc('read_keyword_learning_call',{p_session_id:body.sessionId,p_call_key:body.callKey})));
   }
   const input=parseKeywordLearningInput(body);
   await sourceFor(db,input);
   const env=analysisRuntimeEnv(deps.env,input.model,1,input.originalKey),limits=analysisLimits(env),identity=analysisExecutionIdentity(env,limits);
   const estimateUsd=conservativeCallUsd(input.request,limits);
   if(estimateUsd>.10||estimateUsd>limits.maxCallUsd)return fail('analysis_call_limit',402);
   // These private tests reserve the whole approved per-call allowance. A live
   // response reported a charge above its token estimate; that estimate must
   // not make aggregate/session headroom appear available before settlement.
   const maximumUsd=Math.min(.10,limits.maxCallUsd);
   const generationHash=analysisRequestHash(input.request,identity,{responseModel:env('CONTENT_ANALYSIS_OPENROUTER_RESPONSE_MODEL'),providerName:env('CONTENT_ANALYSIS_OPENROUTER_PROVIDER_NAME')});
   const requestHash=hash(JSON.stringify({generationHash,sourceOrdinal:input.sourceOrdinal,sourceHash:input.sourceHash,originalKey:input.originalKey??null,key:input.request.key}));
   if(input.action==='preflight')return response({preflight:true,maximumUsd,requestHash,executionIdentity:identity,providerCall:false,reserved:false});
   const video=input.originalKey?.startsWith(VIDEO_CALL_PREFIX)===true;
   const reservation=unwrap(await retryVideoLearningStorage(() => db.rpc('reserve_keyword_learning_call',{
    p_session_id:input.sessionId,p_call_key:input.request.key,p_source_ordinal:input.sourceOrdinal,p_source_hash:input.sourceHash,
    p_model:input.model,p_execution_identity:identity,p_request_hash:requestHash,p_maximum_usd:maximumUsd,
    p_request:{request:input.request,originalKey:input.originalKey??null,generationHash},
   }),video)) as Reservation;
   if(!reservation.claimed)return response({...reservation,cached:!!reservation.result,providerCall:false},reservation.call.actual_usd===null?202:200);
   const record = async (result: GenerationResult | null, errorCode: string | null) => {
    const args = {p_session_id:input.sessionId,p_call_key:input.request.key,p_call_id:reservation.call.id,
     p_lease_token:reservation.call.lease_token,p_request_hash:requestHash,p_result:result,p_error_code:errorCode};
    const stored = await db.rpc('record_keyword_learning_call',args);
    if(!video||!transientStorage(stored.error))return unwrap(stored);
    // A lost acknowledgement may have committed the original receipt. Return
    // that receipt without settling it again. An in-progress row may receive
    // the same exact result once more, using the original lease and hash.
    const witness = unwrap(await retryVideoLearningStorage(() => db.rpc('read_keyword_learning_call',{
     p_session_id:input.sessionId,p_call_key:input.request.key,
    }),true)) as Reservation;
    if(witness?.call?.id!==reservation.call.id||witness.requestHash!==requestHash||
     witness.call.lease_token!==reservation.call.lease_token)return fail('keyword_learning_state_conflict',409);
    return witness.completed ? witness : unwrap(await db.rpc('record_keyword_learning_call',args));
   };
   let result:GenerationResult, acknowledgedId:string|undefined;
   try{
    result=await deps.generator(env)(input.request,async generationId=>{
     acknowledgedId=generationId;
     unwrap(await db.rpc('record_openrouter_generation_ack',{
      p_call_id:reservation.call.id,p_lease_token:reservation.call.lease_token,p_request_hash:requestHash,p_generation_id:generationId,
     }));
    });
   }
   catch(error){
    const code=error instanceof AnalysisError?error.code:'analysis_generation_failed';
    const receipt = acknowledgedId ? {providerId:acknowledgedId,value:null,actualUsd:null,observedUsd:null} : null;
    return response({...await record(receipt,code),providerCall:true},202);
   }
   return response({...await record(result,result.validationError??null),providerCall:true});
  }catch(error){
   if(error instanceof AnalysisError)return response({error:{code:error.code,message:'The private evaluation failed its model or capacity preflight.'}},error.code==='analysis_input_limit'?413:error.code==='analysis_call_limit'?402:503);
   return errorResponse(error);
  }
 };
}

import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,readdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {afterAll,beforeAll,beforeEach,describe,expect,it} from 'vitest';
const available=['initdb','pg_ctl','psql'].every(bin=>{try{execFileSync(bin,['--version'],{stdio:'ignore'});return true;}catch{return false;}});
const q=(s:string)=>"'"+s.replaceAll("'","''")+"'",j=(v:unknown)=>q(JSON.stringify(v))+'::jsonb';
const owner='admin-analysis-fixture',content='🚀 AeroBox uses a quiet focus setting. The laboratory found a measurable improvement over the older design.';
const hash=createHash('sha256').update(content).digest('hex'),model='deepseek/deepseek-v4.1-flash-1017';
const identity={adapterVersion:'fixture-v1',route:'openrouter',baseURL:'https://openrouter.ai/api/v1',provider:'openrouter',model,reasoningEffort:null,pricing:{version:'fixture-v1',inputUsdPerMillion:1,outputUsdPerMillion:1,cachedInputUsdPerMillion:null,cacheWriteApplies:false,cacheWriteUsdPerMillion:null}};
const record={id:'review-video',sourceId:'review-source',publishedAt:'2026-10-28T00:00:00Z',url:'https://example.test/video',title:'Review fixture',content,isSample:false,format:'video',contentKind:'transcript',videoFormat:{kind:'regular'},coverage:'partial saved transcript',videoKeywords:[],topics:[],brands:[],videoHighlights:[{text:'Prior reviewed finding'}]};
describe.skipIf(!available)('compact review inbox, disposable PostgreSQL only',()=>{
 let root:string,args:string[],started=false;
 const sql=(s:string)=>execFileSync('psql',args,{input:s,encoding:'utf8',maxBuffer:8*1024*1024,stdio:['pipe','pipe','pipe']}).trim();
 const service=(s:string)=>sql('set role service_role;'+s),json=(s:string)=>JSON.parse(service(s)||'null');
 const source=()=>json(`select record from public.reader_source_updates where user_id=${q(owner)} and id='review-video';`);
 const row=(kind='keyword',proposal:unknown={label:'quiet focus',kind:'technology'})=>json(`insert into public.admin_analysis_reviews(user_id,update_id,source_id,content_hash,kind,dedupe_key,source_snapshot,proposal,reason,provenance)
  values(${q(owner)},'review-video','review-source',${q(hash)},${q(kind)},gen_random_uuid()::text,${j(record)},${j(proposal)},'Unclear naming boundary','{"availability":"unavailable","prompts":[]}')returning to_jsonb(admin_analysis_reviews);`);
 const decide=(r:any,decision='approve',proposal:unknown=null)=>json(`select public.admin_decide_analysis_review(${q(r.id)},${q(r.updated_at)},'admin:fixture',${q(decision)},${proposal===null?'null':j(proposal)});`);
 const legacy=()=>json(`insert into public.admin_keyword_reviews(user_id,update_id,source_id,content_hash,label,kind,confidence,reason,evidence_quote,proposed_ranges,update_title,update_url)
  values(${q(owner)},'review-video','review-source',${q(hash)},'quiet focus','technology',0,'Synthetic uncertainty',${q(content)},'[]','Fixture','https://example.test/video')returning to_jsonb(admin_keyword_reviews);`);
 const job=(state='running',task='summary',result:unknown=null,error:string|null=null)=>sql(`insert into public.reader_content_analysis_jobs(user_id,update_id,source_id,content_hash,source_revision,source_fingerprint,workspace_revision,task,state,lease_token,lease_until,result,error_code)
  select ${q(owner)},a.id,a.source_id,${q(hash)},public.content_analysis_source_revision(a.record),public.content_analysis_source_fingerprint(w.state,a.source_id),w.updated_at,${q(task)},${q(state)},gen_random_uuid(),clock_timestamp()+interval '5 minutes',${result===null?'null':j(result)},${error===null?'null':q(error)}
  from public.reader_source_updates a join public.reader_workspaces w using(user_id)where a.user_id=${q(owner)}and a.id='review-video'returning id;`);
 beforeAll(()=>{
  root=mkdtempSync('/tmp/rcar-');mkdirSync(join(root,'socket'));
  execFileSync('initdb',['-D',join(root,'data'),'-A','trust','-U','postgres','--no-locale','-E','UTF8'],{stdio:'ignore'});
  execFileSync('pg_ctl',['-D',join(root,'data'),'-l',join(root,'postgres.log'),'-o',`-k ${join(root,'socket')} -h '' -p 55541`,'start'],{stdio:'ignore'});started=true;
  args=['-X','-qAt','-v','ON_ERROR_STOP=1','-h',join(root,'socket'),'-p','55541','-U','postgres','-d','postgres'];
  sql(`create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create function auth.jwt()returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb;$$;grant usage on schema public,auth to anon,authenticated,service_role;alter default privileges in schema public grant all on tables to service_role;`);
  const dir=new URL('../supabase/migrations/',import.meta.url);for(const name of readdirSync(dir).filter(x=>x.endsWith('.sql')).sort())sql(readFileSync(new URL(name,dir),'utf8'));
 },40000);
 beforeEach(()=>{
  sql(`truncate public.reader_workspaces cascade;truncate public.reader_source_updates cascade;truncate public.reader_content_analysis_calls cascade;truncate public.admin_audit_events;
   insert into public.reader_workspaces(user_id,state)values(${q(owner)},${j({version:1,followedSourceIds:['review-source'],customSources:[{id:'review-source',platform:'YouTube',url:'https://example.test/source',status:'live'}],importedUpdates:[],savedUpdateIds:[],readLaterIds:[],settings:{}})});
   insert into public.reader_source_updates(user_id,id,source_id,collection_id,published_at,record)values(${q(owner)},'review-video','review-source','fixture','2026-10-28T00:00:00Z',${j(record)});`);
 });
 afterAll(()=>{if(started)execFileSync('pg_ctl',['-D',join(root,'data'),'stop','-m','immediate'],{stdio:'ignore'});if(root)rmSync(root,{recursive:true,force:true});});
 it('lists legacy and new holds without exposing any private table to public roles',()=>{
  row();expect(json('select count(*)::integer from public.admin_analysis_review_queue;')).toBe(1);
  for(const role of ['anon','authenticated'])for(const table of ['admin_analysis_reviews','admin_analysis_prompt_receipts','admin_analysis_review_queue','admin_analysis_review_source_labels'])expect(sql(`select has_table_privilege(${q(role)},${q('public.'+table)},'select');`)).toBe('f');
  for(const role of ['anon','authenticated'])for(const fn of ['record_admin_analysis_prompt(uuid,uuid,text,text,jsonb)','admin_decide_analysis_review(uuid,timestamptz,text,text,jsonb)','sync_admin_analysis_reviews(text,integer)','admin_analysis_published_recap(text,text,text,text,jsonb)','project_approved_keyword_subset()'])expect(sql(`select has_function_privilege(${q(role)},${q('public.'+fn)},'execute');`)).toBe('f');
 });
 it('lists the original review labels and still reads current archive labels when a snapshot is absent', () => {
  const saved = row();
  const missing = service(`insert into public.admin_analysis_reviews(user_id,update_id,source_id,content_hash,kind,dedupe_key,proposal,reason)
    values(${q(owner)},'review-video','review-source',${q(hash)},'recap','no-snapshot','{}','Review needs source') returning id;`);
  service(`update public.reader_source_updates set record = record || ${j({title:'Updated title',url:'https://example.test/updated'})}
    where id='review-video';`);
  const labels = (id: string) => json(`select jsonb_build_array(source_title,source_url) from public.admin_analysis_review_queue where id=${q(id)};`);
  expect(labels(saved.id)).toEqual([record.title,record.url]);
  expect(labels(missing)).toEqual(['Updated title','https://example.test/updated']);
 });
 it('groups a whole video, scores only bound recent drafts and applies only explicitly staged eligible revisions', () => {
  const youtube = { ...record, url: 'https://www.youtube.com/watch?v=abcdefghijk' };
  service(`update public.reader_source_updates set record=${j(youtube)} where id='review-video';
    insert into public.automatic_content_policies(user_id,enabled,starts_at) values(${q(owner)},true,'2026-11-25');`);
  const makeTask = (kind: 'keywords' | 'recap') => service(`insert into public.automatic_content_tasks(user_id,update_id,source_id,content_hash,source_revision,source_fingerprint,source_snapshot,task,state,created_at)
    values(${q(owner)},'review-video','review-source',${q(hash)},public.content_analysis_source_revision(${j(youtube)}),${q('0'.repeat(64))},${j(youtube)},${q(kind)},'review','2026-11-25T00:00:00Z') returning id;`);
  const task = makeTask('keywords'), recapTask = makeTask('recap');
  const save = (name: string, proposal: unknown, reason: string, kind: 'keyword' | 'recap' = 'keyword') => json(`insert into public.admin_analysis_reviews(user_id,update_id,source_id,content_hash,kind,dedupe_key,source_snapshot,proposal,reason,provenance)
    values(${q(owner)},'review-video','review-source',${q(hash)},${q(kind)},${q('automatic:' + (kind === 'recap' ? recapTask : task) + ':' + name)},${j(youtube)},${j(proposal)},${q(reason)},'{"origin":"automatic_content"}') returning to_jsonb(admin_analysis_reviews);`);
  const ready = save('ready', { label: 'AeroBox', kind: 'brand' }, 'The AI checker accepted this suggestion.');
  const partialName = save('partial', { label: 'Aero', kind: 'brand' }, 'The AI checker accepted this suggestion.');
  const wrongCase = save('case', { label: 'aerobox', kind: 'brand' }, 'The AI checker accepted this suggestion.');
  const low = save('failure', {}, 'Automatic generation could not provide a validated draft (analysis_invalid_json).');
  const hold = save('hold', {}, 'Automatic generation could not provide a validated draft (analysis_unknown_charge_hold).');
  const originalHold = row('recap', { highlights: [] });
  const point = 'The laboratory found a measurable improvement over the older design.';
  const citedRecap = save('cited', { highlights: [{ text: point, evidenceQuote: point }] },
    'The independent AI checker found quote-only support for every atomic claim.', 'recap');
  const emptyRecap = save('empty', {}, 'Automatic generation could not provide a validated draft (analysis_output_capacity).', 'recap');
  expect(source().url).toBe(youtube.url);
  expect(json(`select count(*) from public.automatic_content_tasks where id=${q(task)} and created_at >= '2026-11-25';`)).toBe(1);
  expect(json(`select public.admin_video_review_score(r,a) from public.admin_analysis_reviews r join public.reader_source_updates a on a.id=r.update_id and a.user_id=r.user_id where r.id=${q(ready.id)};`)).toBe(100);
  const list = json('select public.admin_grouped_analysis_reviews(0);');
  expect(list).toMatchObject({ groupTotal: 2, total: 8, pageSize: 6 });
  const day = new Date(ready.created_at).toISOString().slice(0, 10);
  expect(json(`select public.admin_grouped_analysis_reviews(0,${q(day)});`).total).toBe(8);
  expect(json("select public.admin_grouped_analysis_reviews(0,'2030-01-01');"))
    .toMatchObject({ groupTotal: 0, total: 0, reviews: [] });
  const scores = Object.fromEntries(list.reviews.map((entry: any) => [entry.id, entry.quality_score]));
  expect(scores).toEqual({ [ready.id]: 100, [partialName.id]: 50, [wrongCase.id]: 50, [low.id]: 0, [hold.id]: 50,
    [originalHold.id]: null, [citedRecap.id]: 50, [emptyRecap.id]: 0 });
  expect(JSON.stringify(list)).not.toContain(content);
  const target = (r: any, decision: string, expected = r.updated_at) => ({ id: r.id, expected, decision });
  const apply = (...targets: unknown[]) => json(`select public.admin_apply_video_reviews(${j(targets)},'admin:fixture');`);
  expect(apply(target(ready, 'approve', '2026-11-24'), target(originalHold, 'reject'), target(hold, 'reject'), target(partialName, 'approve'), target(wrongCase, 'approve')))
    .toEqual(expect.arrayContaining([ready, originalHold, hold, partialName, wrongCase].map(r => ({ id: r.id, error: 'PT409' }))));
  expect(source().videoKeywords).toEqual([]);
  expect(apply(target(ready, 'approve'), target(low, 'reject'), target(citedRecap, 'approve'), target(emptyRecap, 'reject'))).toEqual(expect.arrayContaining([
    { id: ready.id, published: true }, { id: low.id, published: false }, { id: citedRecap.id, error: 'PT409' },
    { id: emptyRecap.id, published: false },
  ]));
  expect(source().videoKeywords).toEqual([{ label: 'AeroBox', ranges: [] }]);
  expect(source().videoHighlights).toEqual(record.videoHighlights);
  expect(decide(citedRecap).published).toBe(true);
  expect(source().videoHighlights).toContainEqual({ text: point });
  expect(apply(target(ready, 'approve'))).toEqual([{ id: ready.id, error: 'PT409' }]);
  for (const role of ['anon', 'authenticated']) for (const fn of ['admin_grouped_analysis_reviews(integer,date)', 'admin_apply_video_reviews(jsonb,text)'])
    expect(sql(`select has_function_privilege(${q(role)},${q('public.' + fn)},'execute');`)).toBe('f');
 });
 it('counts only recent low-confidence and unscored decisions before paginating, while retaining older drafts', () => {
  const recent = '2027-01-03T00:00:00Z', older = '2026-11-30T23:59:59Z';
  const point = { text: 'AeroBox uses a quiet focus setting.', evidenceQuote: 'AeroBox uses a quiet focus setting.' };
  const pointHash = createHash('sha256').update(point.text).digest('hex');
  const fixtureDates: string[] = [];
  const add = (kind: 'keyword' | 'recap', created: string, provenance: object, proposal: object = { label: 'AeroBox', kind: 'product' }) => {
    const id = json(`insert into public.admin_analysis_reviews(user_id,update_id,source_id,content_hash,kind,dedupe_key,source_snapshot,proposal,provenance,reason)
      values(${q(owner)},'review-video','review-source',${q(hash)},${q(kind)},gen_random_uuid()::text,${j(record)},${j(proposal)},${j(provenance)},'Fixture') returning to_jsonb(id);`);
    fixtureDates.push(`(${q(id)}::uuid,${q(created)}::timestamptz)`);
    return id;
  };
  const old = add('keyword', older, { origin: 'automatic_content' });
  const earlierChecked = add('keyword', '2026-12-03T00:00:00Z', { origin: 'automatic_content', confidencePercent: 49 });
  const checker = 'openai/gpt-6.1-sol-pro', sourceRevision = 'a'.repeat(64), requestHash = 'b'.repeat(64);
  const callKey = 'keyword-learning:v1:owner-queue-check';
  const sessionId = sql(`insert into public.keyword_learning_sessions(user_id,state,sources,models,maximum_usd,max_calls,expires_at)
    values(${q(owner)},'released',${j([{ ordinal: 1, updateId: record.id, sourceHash: hash, sourceRevision }])},
      array[${q(checker)}],.1,1,now()+interval '1 hour') returning id;`);
  const callId = sql(`insert into public.reader_content_analysis_calls(user_id,call_key,lease_token,model,source_revision,maximum_usd,state,actual_usd,provider_id,request_hash)
    values(${q(owner)},${q(callKey)},gen_random_uuid(),${q(checker)},${q(hash)},.1,'settled',.004,'fixture-owner-queue',${q(requestHash)}) returning id;`);
  sql(`insert into public.keyword_learning_requests(session_id,call_key,source_ordinal,source_hash,request_hash,request_payload,call_id,completed)
    values(${q(sessionId)},${q(callKey)},1,${q(hash)},${q(requestHash)},
      ${j({ originalKey: 'automatic-video:v1:keywords:combined-v1:check', request: { role: 'checker' } })},${q(callId)},true);`);
  const savedCheck = { origin: 'automatic_content', sessionId, sourceRevision, callKeys: [callKey] };
  const checkedUnscored = add('keyword', '2026-12-03T00:00:00Z', savedCheck);
  const unrelatedCheck = add('keyword', older, { ...savedCheck, callKeys: ['keyword-learning:v1:another-call'] });
  const unsure = add('keyword', recent, { confidencePercent: 49 });
  const unscored = add('keyword', recent, {});
  add('keyword', recent, { confidencePercent: 50 });
  add('keyword', recent, { confidencePercent: 100 });
  add('recap', recent, {}, {});
  add('recap', recent, {}, { highlights: [] });
  const findings = (confidencePercent: number) => ({ findings: [{ textHash: pointHash, quoteHash: pointHash, confidencePercent }] });
  const recap = add('recap', recent, findings(35), { highlights: [point] });
  add('recap', recent, findings(100), { highlights: [point] });
  const unmatched = add('recap', recent, findings(100), { highlights: [{ ...point, text: point.text + ' Another detail.' }] });
  // The insert trigger assigns today's timestamp. Backdate only these disposable fixtures.
  sql(`begin;
    alter table public.admin_analysis_reviews disable trigger admin_analysis_review_evidence_immutable;
    update public.admin_analysis_reviews r set created_at = fixture.created_at
      from (values ${fixtureDates.join(',')}) fixture(id, created_at) where r.id = fixture.id;
    alter table public.admin_analysis_reviews enable trigger admin_analysis_review_evidence_immutable;
    commit;`);
  const queue = (scope: string, page = 0, day: string | null = null) =>
    json(`select public.admin_grouped_analysis_reviews_scoped(${page},${day ? q(day) : 'null'},${q(scope)});`);
  const ids = (page: { reviews: Array<{ id: string }> }) => page.reviews.map(review => review.id).sort();
  const decision = queue('decision');
  expect(decision).toMatchObject({ total: 6, groupTotal: 1, pageSize: 6 });
  expect(ids(decision)).toEqual([earlierChecked, checkedUnscored, unsure, unscored, recap, unmatched].sort());
  expect(ids(queue('decision', 0, '2027-01-03'))).toEqual([unsure, unscored, recap, unmatched].sort());
  expect(queue('decision', 1)).toMatchObject({ total: 6, groupTotal: 1, reviews: [] });
  expect(queue('decision', 0, '2026-11-30').total).toBe(0);
  expect(ids(queue('older'))).toEqual([old, unrelatedCheck].sort());
  expect(queue('older', 0, '2026-12-03').total).toBe(0);
  expect(json('select public.admin_grouped_analysis_reviews(0);').total).toBe(13);
  for (const role of ['anon', 'authenticated']) {
    expect(sql(`select has_function_privilege('${role}','public.admin_grouped_analysis_reviews_scoped(integer,date,text)','execute');`)).toBe('f');
  }
 });
 it('approves or edits a literal keyword atomically through the durable old review decisions',()=>{
  const r=row(),out=decide(r,'approve',{label:'AeroBox',kind:'brand'});expect(out.published).toBe(true);expect(out.record.proposal).toEqual(r.proposal);expect(out.record.resolved).toEqual({label:'AeroBox',kind:'brand'});
  expect(source().videoKeywords).toEqual([{label:'AeroBox',ranges:[]}]);expect(source().videoHighlights).toEqual(record.videoHighlights);expect(source().processing.keywords).toBe('review');
  expect(json(`select count(*)::integer from public.admin_keyword_reviews where status='approved';`)).toBe(1);expect(()=>decide(r)).toThrow();
  expect(()=>sql(`update public.admin_analysis_reviews set reason='rewritten'where id=${q(r.id)};`)).toThrow();
 });
 it('rejects without touching the reader, records the original failure and audit, and refuses stale decisions',()=>{
  const r=row();const before=source();const out=decide(r,'reject');expect(out.published).toBe(false);expect(source()).toEqual(before);expect(out.record.status).toBe('rejected');expect(()=>decide(r,'reject')).toThrow();
  expect(json(`select count(*)::integer from public.admin_audit_events where action='analysis.review.rejected';`)).toBe(1);
 });
 it('blocks ungrounded keyword changes and source drift while still allowing dismissal of stale holds',()=>{
  const r=row();expect(()=>decide(r,'approve',{label:'Invented Name',kind:'brand'})).toThrow();expect(source()).toEqual(record);
  sql(`update public.reader_source_updates set record=jsonb_set(record,'{content}','"changed"')where id='review-video';`);expect(()=>decide(r)).toThrow();expect(decide(r,'reject').record.status).toBe('rejected');
 });
 it('publishes a manually supported recap with literal citations, no invented timing and immutable draft evidence',()=>{
  const proposal={highlights:[{text:'The laboratory measured an improvement over the older design.',evidenceQuote:'The laboratory found a measurable improvement over the older design.'}]};
  const r=row('recap',proposal),out=decide(r);expect(out.published).toBe(true);expect(out.record.proposal).toEqual(proposal);expect(source().videoHighlights).toEqual([{text:proposal.highlights[0].text}]);expect(source().videoSummary.timingBasis).toBe('none');expect(source().processing.recap).toBe('ready');
  expect(json(`select details->'manualSourceReview'from public.admin_audit_events where action='analysis.review.approved';`)).toBe(true);
 });
 it('appends distinct cited approvals from the same held snapshot, preserves their evidence and replays every approved contribution',()=>{
  const quote='The laboratory found a measurable improvement over the older design.';
  const first={highlights:[{text:'Measured improvement.',evidenceQuote:quote}]};
  const second={highlights:[{text:'Measured improvement.',evidenceQuote:quote},{text:'The older design performed worse.',evidenceQuote:quote}]};
  const a=row('recap',first),b=row('recap',second);
  expect(decide(a).published).toBe(true);expect(decide(b).published).toBe(true);
  const expected=[{text:'Measured improvement.'},{text:'The older design performed worse.'}];
  expect(source().videoHighlights).toEqual(expected);
  const saved=json(`select jsonb_agg(jsonb_build_object('proposal',proposal,'resolved',resolved,'snapshot',annotation_snapshot)order by updated_at)from public.admin_analysis_reviews;`);
  expect(saved.map((r:any)=>r.proposal)).toEqual([first,second]);expect(saved.map((r:any)=>r.resolved)).toEqual([first,second]);
  expect(saved.every((r:any)=>r.snapshot.videoHighlights[0].text==='Prior reviewed finding')).toBe(true);
  sql(`update public.reader_source_updates set record=record||'{"videoHighlights":[],"title":"Collector update"}'::jsonb where id='review-video';`);
  expect(source().videoHighlights).toEqual(expected);expect(source().title).toBe('Collector update');
  expect(()=>decide(b)).toThrow();
 });
 it('keeps an already published same-hash recap, timing and keywords while adding later approved points to one reader item',()=>{
  const seed={...record,videoHighlights:[{text:'AeroBox uses a quiet focus setting.',startSeconds:0}],videoSummary:{ruleVersion:'takeaways-v1',status:'ready',captionHash:hash,timingBasis:'captions'},
   transcriptSegments:[{text:'AeroBox uses a quiet focus setting.',startSeconds:0,durationSeconds:10}],videoKeywords:[{label:'AeroBox',ranges:[]}],topics:['AeroBox'],keywordContentHash:hash};
  sql(`update public.reader_source_updates set record=${j(seed)} where id='review-video';`);
  const a=row('recap',{highlights:[{text:'Measured improvement.',evidenceQuote:'The laboratory found a measurable improvement over the older design.'}]}),
   b=row('recap',{highlights:[{text:'AeroBox offers a quiet focus setting.',evidenceQuote:'AeroBox uses a quiet focus setting.'}]});
  decide(a);decide(b);
  const current=source();expect(current.videoHighlights).toEqual([seed.videoHighlights[0],{text:'Measured improvement.'},{text:'AeroBox offers a quiet focus setting.'}]);
  expect(current.videoSummary.timingBasis).toBe('captions');expect(current.videoKeywords).toEqual(seed.videoKeywords);
  expect(current.topics).toEqual(seed.topics);expect(current.keywordContentHash).toBe(hash);
  expect(json('select count(*)::integer from public.reader_source_updates;')).toBe(1);
 });
 it.each([null,'stale'])('never promotes an unpublished or %s recap seed when adding a cited approval',kind=>{
  const seed={...record,videoHighlights:[{text:'Unpublished old claim.'}],...(kind?{videoSummary:{ruleVersion:'takeaways-v1',status:'ready',captionHash:'a'.repeat(64),timingBasis:'none'}}:{})};
  sql(`update public.reader_source_updates set record=${j(seed)} where id='review-video';`);
  decide(row('recap',{highlights:[{text:'Measured improvement.',evidenceQuote:'The laboratory found a measurable improvement over the older design.'}]}));
  expect(source().videoHighlights).toEqual([{text:'Measured improvement.'}]);
 });
 it('rejects an additional recap without changing already published points and keeps new keyword approvals additive',()=>{
  const proposal={highlights:[{text:'Measured improvement.',evidenceQuote:'The laboratory found a measurable improvement over the older design.'}]};
  const a=row('recap',proposal),b=row('recap',proposal);decide(a);const before=source();expect(decide(b,'reject').published).toBe(false);expect(source()).toEqual(before);
  decide(row(),'approve',{label:'quiet focus',kind:'technology'});decide(row('keyword',{label:'AeroBox',kind:'brand'}));
  expect(source().videoHighlights).toEqual(before.videoHighlights);expect(source().videoKeywords.map((p:any)=>p.label).sort()).toEqual(['AeroBox','quiet focus']);
 });
 it('allows thirty distinct published points and duplicate approvals, then rolls back an overflowing contribution without truncation',()=>{
  const seed={...record,videoHighlights:Array.from({length:28},(_,i)=>({text:'Published point '+i+'.'})),videoSummary:{ruleVersion:'takeaways-v1',status:'ready',captionHash:hash,timingBasis:'none'}};
  sql(`update public.reader_source_updates set record=${j(seed)} where id='review-video';`);
  const quote='The laboratory found a measurable improvement over the older design.';
  const a=row('recap',{highlights:[{text:'New point one.',evidenceQuote:quote},{text:'New point two.',evidenceQuote:quote}]}),
   duplicate=row('recap',{highlights:[{text:' New point one. ',evidenceQuote:quote}]}),overflow=row('recap',{highlights:[{text:'New point three.',evidenceQuote:quote}]});
  decide(a);expect(source().videoHighlights).toHaveLength(30);expect(decide(duplicate).published).toBe(true);const before=source();
  expect(()=>decide(overflow)).toThrow();expect(source()).toEqual(before);
  expect(service(`select status from public.admin_analysis_reviews where id=${q(overflow.id)};`)).toBe('pending');
  expect(json("select count(*)::integer from public.admin_audit_events where action='analysis.review.approved';")).toBe(2);
 });
 it('keeps published seed text without stale timing when a same-source refresh drops caption cues',()=>{
  const seed={...record,videoHighlights:[{text:'AeroBox uses a quiet focus setting.',startSeconds:0}],videoSummary:{ruleVersion:'takeaways-v1',status:'ready',captionHash:hash,timingBasis:'captions'},transcriptSegments:[{text:'AeroBox uses a quiet focus setting.',startSeconds:0,durationSeconds:10}]};
  sql(`update public.reader_source_updates set record=${j(seed)} where id='review-video';`);
  decide(row('recap',{highlights:[{text:'Measured improvement.',evidenceQuote:'The laboratory found a measurable improvement over the older design.'}]}));
  sql(`update public.reader_source_updates set record=(record-'transcriptSegments')||'{"videoHighlights":[]}'::jsonb where id='review-video';`);
  expect(source().videoHighlights).toEqual([{text:'AeroBox uses a quiet focus setting.'},{text:'Measured improvement.'}]);
  expect(source().videoSummary.timingBasis).toBe('none');
 });
 it('restores approvals only when a refresh returns to their exact prior source version',()=>{
  const proposal={highlights:[{text:'Measured improvement.',evidenceQuote:'The laboratory found a measurable improvement over the older design.'}]};decide(row('recap',proposal));
  sql(`update public.reader_source_updates set record=record||'{"content":"A different source version.","videoHighlights":[]}'::jsonb where id='review-video';`);
  expect(source().videoHighlights).toEqual([]);
  sql(`update public.reader_source_updates set record=${j(record)} where id='review-video';`);
  expect(source().videoHighlights).toEqual([{text:'Measured improvement.'}]);expect(source().videoSummary.captionHash).toBe(hash);
 });
 it('advances the archive change cursor for approvals while preserving collection time and job history',()=>{
  job('failed','summary',null,'analysis_invalid_summary');
  const r=row('recap',{highlights:[{text:'Measured improvement.',evidenceQuote:'The laboratory found a measurable improvement over the older design.'}]}),
   before=json("select jsonb_build_object('collectedAt',collected_at,'updatedAt',updated_at)from public.reader_source_updates where id='review-video';"),
   jobs=sql('select jsonb_agg(to_jsonb(j)order by id)from public.reader_content_analysis_jobs j;');
  decide(r);
  const after=json("select jsonb_build_object('collectedAt',collected_at,'updatedAt',updated_at)from public.reader_source_updates where id='review-video';");
  expect(after.collectedAt).toBe(before.collectedAt);expect(sql('select jsonb_agg(to_jsonb(j)order by id)from public.reader_content_analysis_jobs j;')).toBe(jobs);
  const changes=json(`select coalesce(jsonb_agg(jsonb_build_object('id',id,'updated_at',updated_at)order by updated_at,id),'[]')from public.reader_source_updates where user_id=${q(owner)}and updated_at>${q(before.updatedAt)}::timestamptz and updated_at<=clock_timestamp();`);
  expect(changes).toEqual([{id:'review-video',updated_at:after.updatedAt}]);
  sql("update public.reader_source_updates set record=record where id='review-video';");
  expect(json("select to_jsonb(updated_at)from public.reader_source_updates where id='review-video';")).toBe(after.updatedAt);
 });
 it.each([
  {summaryHash:'a'.repeat(64),keywordHash:undefined,expected:'a'.repeat(64)},
  {summaryHash:null,keywordHash:undefined,expected:null},
  {summaryHash:'a'.repeat(64),keywordHash:hash,expected:hash},
  {summaryHash:hash,keywordHash:null,expected:null},
 ])('keeps independent keyword provenance when a new recap is approved ($summaryHash / $keywordHash)',scenario=>{
  const seed={...record,videoKeywords:[{label:'Old legacy label',ranges:[]}],topics:['Old legacy label'],
   ...(scenario.summaryHash?{videoSummary:{ruleVersion:'takeaways-v1',status:'ready',captionHash:scenario.summaryHash,timingBasis:'none'}}:{}),
   ...(scenario.keywordHash!==undefined?{keywordContentHash:scenario.keywordHash}:{})};
  sql(`update public.reader_source_updates set record=${j(seed)} where id='review-video';`);
  decide(row('recap',{highlights:[{text:'Measured improvement.',evidenceQuote:'The laboratory found a measurable improvement over the older design.'}]}));
  expect(source().videoSummary.captionHash).toBe(hash);expect(Object.hasOwn(source(),'keywordContentHash')).toBe(true);
  expect(source().keywordContentHash).toBe(scenario.expected);expect(source().videoKeywords).toEqual(seed.videoKeywords);expect(source().topics).toEqual(seed.topics);
  // A later refresh omitting the independent field must not borrow the fresh
  // manual recap hash when the preservation trigger restores that recap.
  sql("update public.reader_source_updates set record=record-'keywordContentHash' where id='review-video';");
  expect(source().keywordContentHash).toBe(scenario.expected);
 });
 it('rejects unsupported/empty recap edits and concurrent recap changes but allows unrelated metadata',()=>{
  const proposal={highlights:[{text:'Measured improvement.',evidenceQuote:'The laboratory found a measurable improvement over the older design.'}]},r=row('recap',proposal);
  expect(()=>decide(r,'approve',{highlights:[]})).toThrow();expect(()=>decide(r,'approve',{highlights:[{text:'False claim',evidenceQuote:'Not actually in the source.'}]})).toThrow();
  sql(`update public.reader_source_updates set record=jsonb_set(record,'{title}','"New title"')where id='review-video';`);expect(decide(r).published).toBe(true);
  const fresh=row('recap',proposal);sql(`delete from public.admin_analysis_reviews where status='approved';update public.reader_source_updates set record=jsonb_set(record,'{videoHighlights}','[{"text":"Different correction"}]')where id='review-video';`);expect(()=>decide(fresh)).toThrow();
 });
 it('retains an approved recap across AI/collector writes for unchanged text, without borrowing it for changed text',()=>{
  const proposal={highlights:[{text:'Measured improvement.',evidenceQuote:'The laboratory found a measurable improvement over the older design.'}]};decide(row('recap',proposal));
  sql(`update public.reader_source_updates set record=record||'{"videoHighlights":[],"title":"Collector refresh","other":"keep"}'::jsonb where id='review-video';`);
  expect(source().videoHighlights).toEqual([{text:'Measured improvement.'}]);expect(source().other).toBe('keep');expect(source().title).toBe('Collector refresh');
  sql(`update public.reader_source_updates set record=record||'{"content":"changed source","videoHighlights":[]}'::jsonb where id='review-video';`);expect(source().videoHighlights).toEqual([]);
 });
 it('captures failed recaps automatically, deduplicates replay and preserves job, archive and charge history',()=>{
  const id=job('failed','summary',null,'analysis_invalid_summary');const before=sql('select to_jsonb(j)from public.reader_content_analysis_jobs j;');expect(json(`select count(*)::integer from public.admin_analysis_reviews where job_id=${q(id)};`)).toBe(1);
  expect(json(`select public.sync_admin_analysis_reviews(${q(owner)});`)).toEqual({captured:0});expect(sql('select to_jsonb(j)from public.reader_content_analysis_jobs j;')).toBe(before);expect(source()).toEqual(record);
  const r=json(`select to_jsonb(r)from public.admin_analysis_reviews r;`);expect(r.provenance.availability).toBe('unavailable');expect(r.provenance.prompts).toEqual([]);expect(r.source_snapshot.content).toBe(content);
 });
 it('stores exact future requests before any monetary reservation, once-per-job source snapshot, and never fabricates historical prompts',()=>{
  const id=job(),lease=sql(`select lease_token from public.reader_content_analysis_jobs where id=${q(id)};`),req={role:'extractor',key:'summary:test:0',system:'Exact system',prompt:'Exact prompt '+content,schema:{type:'object'},maxOutputTokens:500};
  const save=(request:unknown=req,h='a'.repeat(64))=>json(`select public.record_admin_analysis_prompt(${q(id)},${q(lease)},${q(h)},${q(model)},${j(request)});`);
  expect(save().recorded).toBe(true);expect(save().replayed).toBe(true);expect(()=>save({...req,prompt:'changed'})).toThrow();expect(save({...req,key:'summary:test:1'},'b'.repeat(64)).recorded).toBe(true);
  expect(json('select count(*)::integer from public.reader_content_analysis_calls;')).toBe(0);expect(json('select count(*)::integer from public.admin_analysis_prompt_receipts where source_snapshot is not null;')).toBe(1);
  expect(()=>sql(`update public.admin_analysis_prompt_receipts set request='{}';`)).toThrow();
  sql(`insert into public.reader_content_analysis_calls(user_id,job_id,call_key,lease_token,model,source_revision,maximum_usd,state,actual_usd,request_hash)values(${q(owner)},${q(id)},'historical',${q(lease)},${q(model)},${q(hash)},.1,'settled',.001,${q('c'.repeat(64))});`);
  expect(save({...req,key:'historical'},'c'.repeat(64)).recorded).toBe(false);expect(json('select count(*)::integer from public.admin_analysis_prompt_receipts;')).toBe(2);
  sql(`update public.reader_content_analysis_jobs set state='failed',error_code='analysis_failed'where id=${q(id)};`);expect(json('select provenance from public.admin_analysis_reviews;').prompts).toEqual([]);expect(json('select provenance from public.admin_analysis_reviews;').message).toContain('no completed model response');
  sql(`delete from public.reader_source_updates where id='review-video';`);expect(json('select count(*)::integer from public.admin_analysis_reviews;')).toBe(0);expect(json('select count(*)::integer from public.admin_analysis_prompt_receipts;')).toBe(0);expect(json('select count(*)::integer from public.reader_content_analysis_calls;')).toBe(1);
 });
 it('never upgrades an unknown older keyword batch when approving one new literal name',()=>{
  sql(`update public.reader_source_updates set record=record||'{"videoKeywords":[{"label":"Unknown old label","ranges":[]}],"topics":["Unknown old label"]}'::jsonb where id='review-video';`);
  decide(row(),'approve',{label:'AeroBox',kind:'brand'});
  expect(source().keywordContentHash).toBeNull();expect(source().videoKeywords.map((r:any)=>r.label)).toContain('Unknown old label');expect(source().processing?.keywords).not.toBe('ready');
  expect(source().keywordApprovals).toEqual({contentHash:hash,labels:['AeroBox']});
 });
 it.each(['inbox','legacy'])('projects only current approved labels after the actual %s decision, without blessing the old raw batch',path=>{
  const old={label:'Unknown old label',ranges:[{startSeconds:50,endSeconds:60}],seconds:10},seed={...record,videoKeywords:[old],topics:[old.label],brands:[old.label],keywordContentHash:null};
  sql(`update public.reader_source_updates set record=${j(seed)} where id='review-video';`);
  if(path==='inbox')decide(row());else{const r=legacy();json(`select public.admin_review_keyword(${q(r.id)},${q(r.updated_at)},'admin:fixture','approve','quiet focus','technology');`);}
  const approved=source();expect(approved.keywordContentHash).toBeNull();expect(approved.videoKeywords).toContainEqual(old);expect(approved.videoKeywords).toContainEqual({label:'quiet focus',ranges:[]});
  expect(approved.topics).toContain(old.label);expect(approved.brands).toEqual(seed.brands);expect(approved.keywordApprovals).toEqual({contentHash:hash,labels:['quiet focus']});
  const before=source();sql(`update public.reader_source_updates set record=jsonb_set(record,'{keywordApprovals}','{"contentHash":"forged","labels":["Unknown old label","Injected"]}')where id='review-video';`);
  expect(source()).toEqual(before);
  sql("update public.reader_source_updates set record=record-'keywordApprovals'where id='review-video';");expect(source().keywordApprovals).toEqual(before.keywordApprovals);
 });
 it.each(['pending','rejected'])('clears forged proof instead of treating a %s keyword as approved',status=>{
  const r=legacy();if(status==='rejected')json(`select public.admin_review_keyword(${q(r.id)},${q(r.updated_at)},'admin:fixture','reject','quiet focus','technology');`);
  sql(`update public.reader_source_updates set record=record||${j({keywordApprovals:{contentHash:hash,labels:['quiet focus']}})} where id='review-video';`);expect(source().keywordApprovals).toBeUndefined();
  const forged={...record,id:'forged-video',keywordApprovals:{contentHash:hash,labels:['quiet focus']}};
  sql(`insert into public.reader_source_updates(user_id,id,source_id,collection_id,published_at,record)values(${q(owner)},'forged-video','review-source','fixture','2026-10-28T00:00:00Z',${j(forged)});`);
  expect(json("select record from public.reader_source_updates where id='forged-video';").keywordApprovals).toBeUndefined();
 });
 it.each(['content','source','metadata_only'])('clears prior approval proof after %s changes without changing the decision history',change=>{
  decide(row());const reviews=sql('select jsonb_agg(to_jsonb(q)order by id)from public.admin_keyword_reviews q;');expect(source().keywordApprovals.labels).toEqual(['quiet focus']);
  if(change==='content')sql("update public.reader_source_updates set record=jsonb_set(record,'{content}','\"Different transcript\"')where id='review-video';");
  else if(change==='source')sql("update public.reader_source_updates set source_id='another-source',record=jsonb_set(record,'{sourceId}','\"another-source\"')where id='review-video';");
  else sql("update public.reader_source_updates set record=jsonb_set(record,'{contentKind}','\"metadata_only\"')where id='review-video';");
  expect(source().keywordApprovals).toBeUndefined();expect(sql('select jsonb_agg(to_jsonb(q)order by id)from public.admin_keyword_reviews q;')).toBe(reviews);
 });
 it('refreshes approved alias proof immediately after an inbox rejection without touching raw annotations',()=>{
  const text='GPU and graphics cards are explicit terms in this saved transcript.',h=createHash('sha256').update(text).digest('hex'),seed={...record,content:text,videoKeywords:[{label:'Old unknown label',ranges:[]}],topics:['Old unknown label'],keywordContentHash:null};
  sql(`update public.reader_source_updates set record=${j(seed)} where id='review-video';`);
  const prior=json(`insert into public.admin_keyword_reviews(user_id,update_id,source_id,content_hash,label,kind,confidence,reason,evidence_quote,proposed_ranges,update_title,update_url)values(${q(owner)},'review-video','review-source',${q(h)},'GPU','category',0,'Synthetic category',${q(text)},'[]','Fixture','https://example.test/video')returning to_jsonb(admin_keyword_reviews);`);
  json(`select public.admin_review_keyword(${q(prior.id)},${q(prior.updated_at)},'admin:fixture','approve','GPU','category');`);expect(source().keywordApprovals).toEqual({contentHash:h,labels:['GPU']});
  const rejected=json(`insert into public.admin_analysis_reviews(user_id,update_id,source_id,content_hash,kind,dedupe_key,source_snapshot,proposal,reason)values(${q(owner)},'review-video','review-source',${q(h)},'keyword',gen_random_uuid()::text,${j(seed)},'{"label":"graphics cards","kind":"category"}','Synthetic alias uncertainty')returning to_jsonb(admin_analysis_reviews);`),before=source();
  expect(decide(rejected,'reject').published).toBe(false);const after=source();expect(after.keywordApprovals).toBeUndefined();delete before.keywordApprovals;expect(after).toEqual(before);
 });
 it('backfills actual earlier approvals as derived metadata only, preserving raw annotations, collection time and job history',()=>{
  const seed={...record,videoKeywords:[{label:'Old unknown label',ranges:[]}],topics:['Old unknown label'],keywordContentHash:null};sql(`update public.reader_source_updates set record=${j(seed)} where id='review-video';`);
  const r=legacy();json(`select public.admin_review_keyword(${q(r.id)},${q(r.updated_at)},'admin:fixture','approve','quiet focus','technology');`);
  decide(row('recap',{highlights:[{text:'Measured improvement.',evidenceQuote:'The laboratory found a measurable improvement over the older design.'}]}));job('failed','summary',null,'analysis_invalid_summary');
  // Emulate a decision made before this additive projection existed.
  sql("alter table public.reader_source_updates disable trigger y_admin_keyword_approved_subset;update public.reader_source_updates set record=record-'keywordApprovals'where id='review-video';alter table public.reader_source_updates enable trigger y_admin_keyword_approved_subset;");
  const before=source(),collected=sql("select collected_at from public.reader_source_updates where id='review-video';"),jobs=sql('select jsonb_agg(to_jsonb(j)order by id)from public.reader_content_analysis_jobs j;'),reviews=sql('select jsonb_agg(to_jsonb(q)order by id)from public.admin_keyword_reviews q;');
  const migration=readFileSync(new URL('../supabase/migrations/20261029022238_approved_keyword_subset.sql',import.meta.url),'utf8');sql(migration.slice(migration.indexOf('update public.reader_source_updates a set record=a.record')));
  const after=source();expect(after.keywordApprovals).toEqual({contentHash:hash,labels:['quiet focus']});delete after.keywordApprovals;expect(after).toEqual(before);
  expect(sql("select collected_at from public.reader_source_updates where id='review-video';")).toBe(collected);expect(sql('select jsonb_agg(to_jsonb(j)order by id)from public.reader_content_analysis_jobs j;')).toBe(jobs);expect(sql('select jsonb_agg(to_jsonb(q)order by id)from public.admin_keyword_reviews q;')).toBe(reviews);
 });
 it('captures literal pending proposals with valid legacy kinds and hides duplicate legacy queue rows',()=>{
  const id=job('prepared','keywords',{state:'review',pending:[{label:'quiet focus',kind:'feature',reason:'Uncertain setting name'}]});
  const r=json(`select to_jsonb(r)from public.admin_analysis_reviews r where job_id=${q(id)};`);expect(r.proposal.kind).toBe('category');expect(decide(r,'reject').published).toBe(false);expect(source()).toEqual(record);
  expect(json('select count(*)::integer from public.admin_analysis_review_queue;')).toBe(1);
 });
 it('paginates only actual saved generation prompts and never labels an extra planned request as executed',()=>{
  const id=job(),lease=sql(`select lease_token from public.reader_content_analysis_jobs where id=${q(id)};`);
  for(let i=0;i<5;i++){
   const request={key:'request:'+i,role:'extractor',system:'Actual system',prompt:'Actual prompt '+i},h=String(i+1).repeat(64);
   json(`select public.record_admin_analysis_prompt(${q(id)},${q(lease)},${q(h)},${q(model)},${j(request)});`);
   if(i<4)sql(`insert into public.reader_content_analysis_calls(user_id,job_id,call_key,lease_token,model,source_revision,maximum_usd,state,actual_usd,request_hash,result,result_at)values(${q(owner)},${q(id)},${q(request.key)},${q(lease)},${q(model)},${q(hash)},.1,'settled',.001,${q(h)},'{}',clock_timestamp());`);
  }
  sql(`update public.reader_content_analysis_jobs set state='failed',error_code='analysis_invalid_summary'where id=${q(id)};`);
  const r=json('select to_jsonb(r)from public.admin_analysis_reviews r;');expect(r.provenance.prompts).toEqual([]);expect(r.provenance.promptReceiptIds).toHaveLength(4);
  const a=json(`select public.read_admin_analysis_review_prompts(${q(r.id)},0);`),b=json(`select public.read_admin_analysis_review_prompts(${q(r.id)},1);`);
  expect(a.total).toBe(4);expect(a.prompts).toHaveLength(3);expect(b.prompts).toHaveLength(1);expect([...a.prompts,...b.prompts].map(p=>p.prompt)).toEqual(['Actual prompt 0','Actual prompt 1','Actual prompt 2','Actual prompt 3']);
  expect(sql("select has_function_privilege('anon','public.read_admin_analysis_review_prompts(uuid,integer)','execute');")).toBe('f');
 });
 it('rolls back approval, reader publication and legacy decisions if the mandatory audit cannot be written',()=>{
  const proposal={highlights:[{text:'Measured improvement.',evidenceQuote:'The laboratory found a measurable improvement over the older design.'}]},r=row('recap',proposal);
  sql(`create function public.review_test_audit_failure()returns trigger language plpgsql as $$begin raise exception 'fixture audit unavailable';end;$$;create trigger review_test_audit_failure before insert on public.admin_audit_events for each row execute function public.review_test_audit_failure();`);
  try{expect(()=>decide(r)).toThrow();expect(source()).toEqual(record);expect(service(`select status from public.admin_analysis_reviews where id=${q(r.id)};`)).toBe('pending');}
  finally{sql('drop trigger review_test_audit_failure on public.admin_audit_events;drop function public.review_test_audit_failure();');}
 });

 it.each(['approve','reject'])('never reopens a human-%s keyword when a later automatic pending output arrives',decision=>{
  const existing=row();decide(existing,decision);
  const id=job('prepared','keywords',{state:'review',pending:[{label:'quiet focus',kind:'feature',reason:'Automatic uncertainty'}]});
  expect(json(`select count(*)::integer from public.admin_analysis_reviews where job_id=${q(id)};`)).toBe(0);
  expect(json("select count(*)::integer from public.admin_analysis_review_queue where status='pending';")).toBe(0);
 });
 it('shows the resolved legacy decision if another admin tab decides a previously captured pending item',()=>{
  job('prepared','keywords',{state:'review',pending:[{label:'quiet focus',kind:'technology',reason:'Automatic uncertainty'}]});
  const legacy=json(`insert into public.admin_keyword_reviews(user_id,update_id,source_id,content_hash,label,kind,confidence,reason,evidence_quote,proposed_ranges,update_title,update_url)values(${q(owner)},'review-video','review-source',${q(hash)},'quiet focus','technology',0,'Legacy pending',${q(content)},'[]','Fixture','https://example.test/video')returning to_jsonb(admin_keyword_reviews);`);
  json(`select public.admin_review_keyword(${q(legacy.id)},${q(legacy.updated_at)},'admin:other','reject','quiet focus','technology');`);
  const page=json("select jsonb_agg(jsonb_build_object('origin',origin,'status',status))from public.admin_analysis_review_queue;");
  expect(page).toEqual([{origin:'legacy_keyword',status:'rejected'}]);
 });

 it('keeps an unknown old charge byte-exact and blocks before recording or reserving another attempt',()=>{
  const id=job(),lease=sql(`select lease_token from public.reader_content_analysis_jobs where id=${q(id)};`),h='a'.repeat(64),request={key:'unknown',role:'extractor',system:'Exact system',prompt:'Exact source request'};
  sql(`insert into public.reader_content_analysis_calls(user_id,job_id,call_key,lease_token,model,source_revision,maximum_usd,state,request_hash)select ${q(owner)},id,'unknown',gen_random_uuid(),${q(model)},source_revision,.1,'unknown',${q(h)}from public.reader_content_analysis_jobs where id=${q(id)};`);
  const before=sql('select to_jsonb(c)from public.reader_content_analysis_calls c;');
  expect(json(`select public.record_admin_analysis_prompt(${q(id)},${q(lease)},${q(h)},${q(model)},${j(request)});`)).toMatchObject({recorded:false,blockedReason:'analysis_unknown_charge_hold'});
  expect(sql('select to_jsonb(c)from public.reader_content_analysis_calls c;')).toBe(before);expect(json('select count(*)::integer from public.admin_analysis_prompt_receipts;')).toBe(0);
 });
 it('records only the next authorized zero-charge attempt and never uses an old HTTP response as that attempt evidence',()=>{
  const id=job(),lease=sql(`select lease_token from public.reader_content_analysis_jobs where id=${q(id)};`),h='a'.repeat(64),request={key:'zero-retry',role:'extractor',system:'Exact system',prompt:'Exact new retry request'};
  const cid=sql(`insert into public.reader_content_analysis_calls(user_id,job_id,call_key,lease_token,model,source_revision,maximum_usd,state,actual_usd,observed_usd,request_hash,execution_identity,result_at,settled_at,retry_authorized,rejection_receipt,generation_receipt,retry_authorization_receipt,retry_not_before)
   select ${q(owner)},id,'zero-retry',gen_random_uuid(),${q(model)},source_revision,.1,'settled',0,0,${q(h)},${j(identity)},clock_timestamp(),clock_timestamp(),true,'{}','{}','{}',clock_timestamp()-interval '1 minute'from public.reader_content_analysis_jobs where id=${q(id)}returning id;`);
  const before=sql('select to_jsonb(c)from public.reader_content_analysis_calls c;');
  expect(json(`select public.record_admin_analysis_prompt(${q(id)},${q(lease)},${q(h)},${q(model)},${j(request)});`)).toMatchObject({recorded:true,capturedForAttempt:2});expect(sql('select to_jsonb(c)from public.reader_content_analysis_calls c;')).toBe(before);
  sql(`update public.reader_content_analysis_jobs set state='failed',error_code='analysis_provider_rate_limited'where id=${q(id)};`);
  const old=json('select to_jsonb(r)from public.admin_analysis_reviews r;');expect(json(`select public.read_admin_analysis_review_prompts(${q(old.id)},0);`).prompts).toEqual([]);
  // Exercise the existing guarded native attempt transition in this disposable fixture.
  sql(`insert into public.reader_content_analysis_call_attempts(call_id,attempt_number,lease_token,request_hash,execution_identity,model,maximum_usd,actual_usd,observed_usd,reserved_at,settled_at,rejection_receipt,generation_receipt,retry_authorization_receipt,retry_authorized,retry_not_before)
   select id,attempt_number,lease_token,request_hash,execution_identity,model,maximum_usd,actual_usd,observed_usd,attempt_reserved_at,settled_at,rejection_receipt,generation_receipt,retry_authorization_receipt,retry_authorized,retry_not_before from public.reader_content_analysis_calls where id=${q(cid)};
   update public.reader_content_analysis_calls set attempt_number=2,lease_token=${q(lease)},state='reserved',actual_usd=null,observed_usd=null,provider_id=null,result_at=null,settled_at=null,rejection_receipt=null,generation_receipt=null,retry_authorization_receipt=null,retry_authorized=false,retry_not_before=null,attempt_reserved_at=clock_timestamp()where id=${q(cid)};
   update public.reader_content_analysis_calls set state='settled',actual_usd=.001,observed_usd=.001,result='{}',result_at=clock_timestamp()where id=${q(cid)};
   update public.reader_content_analysis_jobs set attempts=2,error_code='analysis_invalid_summary'where id=${q(id)};`);
  const next=json(`select to_jsonb(r)from public.admin_analysis_reviews r where id<>${q(old.id)};`);expect(json(`select public.read_admin_analysis_review_prompts(${q(next.id)},0);`).prompts[0].prompt).toBe(request.prompt);expect(json(`select public.read_admin_analysis_review_prompts(${q(old.id)},0);`).prompts).toEqual([]);
 });
 it('retains legacy cached successes without fabricating a prompt even when the old request_hash column is null',()=>{
  const id=job(),lease=sql(`select lease_token from public.reader_content_analysis_jobs where id=${q(id)};`),h='a'.repeat(64),request={key:'cached-legacy',role:'extractor',system:'Current system',prompt:'Current template must not be stored'};
  sql(`insert into public.reader_content_analysis_calls(user_id,job_id,call_key,lease_token,model,source_revision,maximum_usd,state,actual_usd,result)select ${q(owner)},id,'cached-legacy',gen_random_uuid(),${q(model)},source_revision,.1,'settled',.001,${j({requestHash:h,value:{}})} from public.reader_content_analysis_jobs where id=${q(id)};`);
  expect(json(`select public.record_admin_analysis_prompt(${q(id)},${q(lease)},${q(h)},${q(model)},${j(request)});`)).toMatchObject({recorded:false,cached:true});expect(json('select count(*)::integer from public.admin_analysis_prompt_receipts;')).toBe(0);
 });
 it('does not reopen the corrected spelling after an administrator edits and approves an older candidate',()=>{
  decide(row(),'approve',{label:'AeroBox',kind:'brand'});
  const id=job('prepared','keywords',{state:'review',pending:[{label:'AeroBox',kind:'brand',reason:'Automatic uncertainty'}]});
  expect(json(`select count(*)::integer from public.admin_analysis_reviews where job_id=${q(id)};`)).toBe(0);
 });

});

import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { journaledMigration } from '../scripts/cloudflare-release-migrations.mjs';
import { ReaderReleaseDb, jsonSql, quote, readerSources, sha256 } from './helpers/reader-release-db.mjs';

const migration = '20261203132933_daily_pipeline_receipts.sql';
const measurementMigration = '20261204072917_distinguish_pipeline_exclusions_and_keyword_lineage.sql';
const migrations = new URL('../supabase/migrations/', import.meta.url);
const release = 'a'.repeat(40);
const day = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0,10);
const slot = quote(day + 'T20:30:00Z');
const evening = quote(day + 'T19:00:00Z');
const cutoff = quote(day + 'T07:00:00Z');
const reader = 'private-fixture-reader';
const channels = ['UCdBK94H6oZT2Q7l0-b0xmMg','UCeeFfhMcJa1kjtfZAGskOCA','UChIs72whgZI9w6d6FhwGGHA'];
const q = quote, j = jsonSql;
const envelope = '00000000-0000-4000-8000-000000000001';
const dailyJob = '00000000-0000-4000-8000-000000000002';
const generation = '00000000-0000-4000-8000-000000000003';
const content = 'The AeroBox uses less power in the reported comparison. The measured result applies only to the smaller model.';
const sources = channels.map((channel,index) => ({ id:'fixture-source-'+index, name:'Fixture source '+index, platform:'YouTube', status:'ready', url:'https://www.youtube.com/channel/'+channel }));
const update = { id:'fixture-update', sourceId:sources[0].id, url:'https://www.youtube.com/watch?v=fixture0001', publishedAt:day+'T18:00:00Z',
  title:'Fixture video', format:'video', contentKind:'transcript', videoFormat:{kind:'regular'}, isSample:false, isShort:false, content };
const sourceHash = sha256(content);
const measure = (database = 420_000_000, filesystem = 300_000_000) =>
  `select recap_internal.measure_daily_pipeline(${slot},${database},${filesystem});`;

describe('daily pipeline receipts on PostgreSQL 17', () => {
  let server, baseline;
  beforeAll(() => {
    server = new ReaderReleaseDb();
    baseline = server.fresh();
    for (const sql of readerSources()) server.sql(baseline,sql);
    for (const file of readdirSync(migrations).filter(file => file.endsWith('.sql') && file >= '20261111023125' && file < migration).sort()) {
      server.sql(baseline,readFileSync(new URL(file,migrations),'utf8'));
    }
  },45_000);
  afterAll(() => server?.close());

  function fixture() {
    const db = server.fresh();
    server.sql('postgres', `drop database ${db}; create database ${db} template ${baseline};`);
    const sql = query => server.sql(db,query);
    const source = readFileSync(new URL(migration,migrations),'utf8');
    const digest = sha256(source);
    const reviewed = journaledMigration(migration,source,digest);
    sql(reviewed.replace(/\ncommit;\s*$/u,'\nrollback;\n'));
    expect(sql("select to_regclass('recap_internal.daily_pipeline_receipts') is null and not exists(select 1 from supabase_migrations.schema_migrations where version='20261203132933');")).toBe('t');
    sql(reviewed);
    expect(sql("select cardinality(statements),encode(sha256(convert_to(statements[1],'UTF8')),'hex') from supabase_migrations.schema_migrations where version='20261203132933';")).toBe('1|'+digest);
    for (const file of readdirSync(migrations).filter(file => file.endsWith('.sql') && file > migration && file < measurementMigration).sort()) {
      sql(readFileSync(new URL(file,migrations),'utf8'));
    }
    const measurementSource = readFileSync(new URL(measurementMigration,migrations),'utf8');
    const measurementDigest = sha256(measurementSource);
    const measurementReviewed = journaledMigration(measurementMigration,measurementSource,measurementDigest);
    sql(measurementReviewed.replace(/\ncommit;\s*$/u,'\nrollback;\n'));
    expect(sql("select position('format_eligible_if_regular' in pg_get_functiondef('recap_internal.measure_daily_pipeline(timestamptz,bigint,bigint)'::regprocedure))=0;")).toBe('t');
    sql(measurementReviewed);
    expect(sql("select cardinality(statements),encode(sha256(convert_to(statements[1],'UTF8')),'hex') from supabase_migrations.schema_migrations where version='20261204072917';")).toBe('1|'+measurementDigest);
    return sql;
  }

  function pipeline(sql) {
    const workspace = { version:1, customSources:sources, followedSourceIds:sources.map(s=>s.id),
      importedUpdates:[], savedUpdateIds:[], readLaterIds:[], settings:{} };
    sql(`update public.hosting_runtime_control set owner='cloudflare', paused=false, old_host_fenced=true, epoch=18, release=${q(release)};
      insert into public.reader_workspaces(user_id,state) values(${q(reader)},${j(workspace)});
      insert into public.reader_collection_policies(user_id,enabled,provider_enabled,daily_limit_usd,lifetime_limit_usd) values(${q(reader)},true,true,.1,1);
      insert into recap_internal.hourly_youtube_pilot(reader_id,epoch,release,channel_ids,envelope_id,proof_day,recurring)
        values(${q(reader)},18,${q(release)},array[${channels.map(q).join(',')}],${q(envelope)},${q(day)},true);
      insert into public.daily_briefing_schedules(reader_id) values(${q(reader)});
      insert into recap_internal.daily_briefing_pilot(reader_id) values(${q(reader)});
      update public.daily_briefing_control set enabled=true;
      insert into public.hosting_work(key,kind,epoch,release,state,lease_token,lease_until,created_at,updated_at)
        select 'cron:hourly-collection:18:'||floor(extract(epoch from at)/300)::bigint,'hourly-collection',18,${q(release)},'completed',gen_random_uuid(),
          at+interval '15 minutes',at+interval '10 seconds',at+interval '90 seconds'
        from generate_series(${evening}::timestamptz-interval '22 hours',${evening}::timestamptz+interval '1 hour',interval '1 hour') at;
      insert into public.hosting_work(key,kind,epoch,release,state,lease_token,lease_until,created_at,updated_at)
        select 'cron:daily-briefing:18:'||floor(extract(epoch from at)/300)::bigint,'daily-briefing',18,${q(release)},'completed',gen_random_uuid(),
          at+interval '15 minutes',at+interval '10 seconds',at+interval '90 seconds' from (select ${cutoff}::timestamptz at) tick;
      insert into public.daily_briefing_jobs(id,reader_id,local_date,period_start,cutoff_at,generation,workspace_revision,input,state,created_at)
        values(${q(dailyJob)},${q(reader)},${q(day)},${cutoff}::timestamptz-interval '1 day',${cutoff},${q(generation)},${cutoff},'{}','finished',${cutoff}::timestamptz+interval '20 seconds');
      insert into public.daily_briefings(id,reader_id,local_date,period_start,cutoff_at,status,snapshot,workspace_revision,generation,created_at)
        values(${q(dailyJob)},${q(reader)},${q(day)},${cutoff}::timestamptz-interval '1 day',${cutoff},'awaiting_review','{"topics":[]}',${cutoff},${q(generation)},${cutoff}::timestamptz+interval '21 seconds');`);
    for (const [index,source] of sources.entries()) {
      sql(`insert into public.reader_collection_source_state(user_id,source_id,fingerprint,channel_id)
        values(${q(reader)},${q(source.id)},${q(sourceHash)},${q(channels[index])});
        insert into public.reader_collection_checks(user_id,source_id,source_name,source_url,platform,status,started_at,finished_at,details)
        values(${q(reader)},${q(source.id)},${q(source.name)},${q(source.url)},'YouTube','unchanged',${evening}::timestamptz+interval '20 seconds',
          ${evening}::timestamptz+interval '80 seconds','{"discoveryStatus":"rss_no_due_uploads","rssDueUploads":0,"rssTargetedUploads":0,"rssInvalidRows":0}');`);
    }
  }

  function launched(sql) {
    const source = sources[0];
    const key = 'youtube-discovery:'+channels[0]+':'+day;
    sql(`update public.reader_collection_checks set details='{"rssDueUploads":1,"rssTargetedUploads":1,"rssInvalidRows":0}' where source_id=${q(source.id)};
      with reservation as (
        insert into public.collection_budget_reservations(request_key,kind,maximum_usd,provider,actor_id)
        values('fixture-discovery','job',.02,'apify','fixture-actor') returning id
      ), job as (
        insert into public.collection_jobs(user_id,source_id,source_name,source_url,platform,provider,status)
        values(${q(reader)},${q(source.id)},${q(source.name)},${q(source.url)},'YouTube','apify','running') returning id
      ), provider_job as (
        insert into public.reader_collection_provider_jobs(user_id,source_id,item_key,source_fingerprint,check_id,job_id,reservation_id,actor_id,
          maximum_usd,state,provider_run_id,created_at,discovery_targets)
        select ${q(reader)},${q(source.id)},${q(key)},${q(sourceHash)},c.id,job.id,reservation.id,'fixture-actor',.02,'completed',
          'fixture-run',${evening}::timestamptz+interval '40 seconds',${j([{videoId:'fixture0001',publishedAt:update.publishedAt}])}
        from public.reader_collection_checks c cross join job cross join reservation where c.source_id=${q(source.id)} returning id
      ) insert into recap_internal.hourly_youtube_pilot_daily(envelope_id,channel_id,utc_day,stage,provider_job_id)
        select ${q(envelope)},${q(channels[0])},${q(day)},'discovery',id from provider_job;`);
  }

  function archive(sql) {
    sql(`insert into public.reader_source_updates(user_id,id,source_id,collection_id,published_at,record,collected_at)
        values(${q(reader)},${q(update.id)},${q(update.sourceId)},'fixture',${q(update.publishedAt)},${j(update)},${evening});
      insert into public.reader_collection_seen_items(user_id,source_id,item_key,archive_id)
        values(${q(reader)},${q(update.sourceId)},'youtube:fixture0001',${q(update.id)});
      insert into public.automatic_content_policies(user_id,enabled,starts_at) values(${q(reader)},true,${cutoff});`);
  }

  it('accepts 24 natural hourly completions, explicit zero-due RSS receipts and an honest held recap', () => {
    const sql = fixture();
    pipeline(sql);
    expect(JSON.parse(sql(measure()))).toMatchObject({ failures:[], hourly:{on_time:24,stuck:0}, evening:{channels:3,launched:0,quiet:3},
      recap:{ok:true,status:'awaiting_review',topics:0}, budget:{operatingLimitUsd:18,limitUsd:20} });
    sql("update public.hosting_work set state='uncertain' where kind='hourly-collection' and key=(select min(key) from public.hosting_work where kind='hourly-collection');");
    expect(JSON.parse(sql(measure(420_000_001,299_999_999))).failures).toEqual(['hourly_collection','database_storage','filesystem_storage']);
    expect(JSON.parse(sql(measure(420_000_000,'null'))).failures).toContain('filesystem_storage');
  });

  it('still fails when a natural hourly frame is absent', () => {
    const sql = fixture();
    pipeline(sql);
    sql("delete from public.hosting_work where key=(select min(key) from public.hosting_work where kind='hourly-collection');");
    expect(JSON.parse(sql(measure()))).toMatchObject({
      failures:['hourly_collection'], hourly:{on_time:23,stuck:0},
    });
  });

  it('requires an exact bound RSS target in the archive and distinguishes absent analysis from explicit cap holds', () => {
    const sql = fixture();
    pipeline(sql);
    launched(sql);
    expect(JSON.parse(sql(measure()))).toMatchObject({ failures:['rss_archive'], archive:{targets:1,archived:0} });
    archive(sql);
    expect(JSON.parse(sql(measure()))).toMatchObject({ failures:['analysis_tasks'], archive:{targets:1,archived:1}, analysis:{expected:2,gaps:2} });
    sql(`insert into public.automatic_content_tasks(user_id,update_id,source_id,content_hash,source_revision,source_fingerprint,source_snapshot,task,state,error_code)
      select user_id,id,source_id,${q(sourceHash)},public.content_analysis_source_revision(record),${q(sourceHash)},record,kind,'blocked','analysis_daily_budget_exhausted'
      from public.reader_source_updates cross join (values('keywords'),('recap')) kind(kind);`);
    expect(JSON.parse(sql(measure()))).toMatchObject({ failures:[], analysis:{expected:2,tasks:2,capped:2,gaps:0} });
  });

  it('counts explicit format exclusions separately and still fails for an archive with a different eligibility gap', () => {
    const sql = fixture();
    pipeline(sql);
    launched(sql);
    archive(sql);
    sql(`update public.reader_source_updates set record=jsonb_set(record,'{videoFormat,kind}','"unknown"');`);
    expect(JSON.parse(sql(measure()))).toMatchObject({ failures:[], analysis:{expected:0,gaps:0,ineligible:1,unhandled:0} });
    sql(`update public.reader_workspaces set state=jsonb_set(state,'{followedSourceIds}','[]');`);
    expect(JSON.parse(sql(measure()))).toMatchObject({
      failures:['analysis_tasks'], analysis:{expected:0,gaps:0,ineligible:0,unhandled:1},
    });
  });

  it('deduplicates checker retries, measures kept claims against bound inputs and checks original keyword literals', () => {
    const sql = fixture();
    pipeline(sql);
    launched(sql);
    archive(sql);
    const model = 'openai/gpt-6.1-sol-pro';
    const exactQuote = content.split('. ')[0] + '.';
    const kept = { text:'The smaller AeroBox uses less power in the test.', evidenceQuote:exactQuote };
    const rejected = { text:'Every AeroBox uses less power.', evidenceQuote:exactQuote };
    const findings = [kept,rejected].map(({text,evidenceQuote},index) => ({ index,text,evidenceSpan:{quoteHash:sha256(evidenceQuote)} }));
    const prompt = JSON.stringify({ task:'recap_check', findings });
    for (const kind of ['recap','keywords']) {
      const session = sql(`insert into public.keyword_learning_sessions(user_id,state,sources,models,maximum_usd,max_calls,expires_at)
        values(${q(reader)},'closed','[]',array[${q(model)}],.30,4,now()+interval '1 hour') returning id;`);
      if (kind === 'recap') {
        for (const suffix of ['original','retry']) {
          const callKey = 'keyword-learning:v1:'+suffix;
          sql(`with call as (insert into public.reader_content_analysis_calls(user_id,call_key,lease_token,model,source_revision,maximum_usd,actual_usd,state)
            values(${q(reader)},${q(callKey)},gen_random_uuid(),${q(model)},${q(sourceHash)},.1,.01,'settled') returning id)
            insert into public.keyword_learning_requests(session_id,call_key,source_ordinal,source_hash,request_hash,request_payload,call_id,result,completed)
            select ${q(session)},${q(callKey)},1,${q(sourceHash)},${q(sourceHash)},${j({originalKey:'automatic-video:v1:recap:check:0:'+suffix,request:{prompt}})},id,
              ${j({value:{verdicts:findings.map(({index})=>({index}))}})},true from call;`);
        }
      }
      const task = sql(`insert into public.automatic_content_tasks(user_id,update_id,source_id,content_hash,source_revision,source_fingerprint,
        source_snapshot,task,state,session_id,review_count)
        select user_id,id,source_id,${q(sourceHash)},public.content_analysis_source_revision(record),${q(sourceHash)},record,${q(kind)},'review',${q(session)},1
        from public.reader_source_updates returning id;`);
      sql(`insert into recap_internal.automatic_video_pilot_tasks(task_id,catch_up) values(${q(task)},false);`);
      const review = kind === 'recap' ? { highlights:[kept] } : { label:'AeroBox',kind:'product' };
      const reviewKind = kind === 'recap' ? 'recap' : 'keyword';
      sql(`insert into public.admin_analysis_reviews(user_id,update_id,source_id,content_hash,kind,dedupe_key,source_snapshot,proposal,reason,provenance)
        select user_id,id,source_id,${q(sourceHash)},${q(reviewKind)},${q('automatic:'+task+':'+reviewKind)},record,${j(review)},
          'Fixture original review',${j({sessionId:session})} from public.reader_source_updates;`);
    }
    expect(JSON.parse(sql(measure()))).toMatchObject({ failures:['checker_pass_rate'],
      checker:{checked:2,passed:1,kept:1,pass_percent:50},
      keywords:{expected:1,drafts:1,exact:1,missing:0,lineage:{pilot:1,backfill:0,other:0}} });
    sql(`delete from public.admin_analysis_reviews where kind='keyword';`);
    const addKeyword = (key, label, snapshot = 'record') => sql(`
      insert into public.admin_analysis_reviews(user_id,update_id,source_id,content_hash,kind,dedupe_key,source_snapshot,proposal,reason)
        select user_id,id,source_id,${q(sourceHash)},'keyword',${q(key)},${snapshot},${j({label,kind:'product'})},
          'Fixture original review' from public.reader_source_updates;`);
    addKeyword('video-backfill-20261204:stale-caption', 'AeroBox',
      `record || '{"transcriptSegments":[{"startSeconds":1,"text":"Different timing"}]}'::jsonb`);
    expect(JSON.parse(sql(measure()))).toMatchObject({
      failures:['checker_pass_rate','keyword_citations'], keywords:{expected:1,drafts:0,exact:0,missing:1},
    });
    addKeyword('video-backfill-20261204:current-caption', 'AeroBox');
    expect(JSON.parse(sql(measure()))).toMatchObject({
      failures:['checker_pass_rate'], keywords:{expected:1,drafts:1,exact:1,missing:0,lineage:{pilot:0,backfill:1,other:0}},
    });
    addKeyword('other-session:duplicate-current-caption', 'AeroBox');
    sql(`update public.automatic_content_tasks set review_count=2 where task='keywords';`);
    expect(JSON.parse(sql(measure()))).toMatchObject({
      failures:['checker_pass_rate','keyword_citations'], keywords:{expected:2,drafts:2,exact:2,missing:1},
    });
    sql(`update public.automatic_content_tasks set review_count=0 where task='keywords';`);
    expect(JSON.parse(sql(measure()))).toMatchObject({
      failures:['checker_pass_rate'], keywords:{expected:0,drafts:2,exact:2,missing:0},
    });
    addKeyword('video-backfill-20261204:inexact-label', 'AEROBOX');
    expect(JSON.parse(sql(measure()))).toMatchObject({
      failures:['checker_pass_rate','keyword_citations'], keywords:{expected:0,drafts:3,exact:2,missing:0},
    });
  });

  it('keeps receipt data and write/read functions private, and reports missing or failed phases without receipt contents', () => {
    const sql = fixture();
    expect(() => sql('set role anon; select public.read_daily_pipeline_health();')).toThrow(/42501/);
    expect(() => sql('set role authenticated; select public.record_daily_pipeline_check(18,null,now(),null,null);')).toThrow(/42501/);
    expect(() => sql('set role service_role; select * from recap_internal.daily_pipeline_receipts;')).toThrow(/42501/);
    expect(() => sql('set role service_role; ' + measure())).toThrow(/42501/);
    expect(() => sql('set role service_role; select public.record_daily_pipeline_check(18,null,null,null,null);')).toThrow(/PT400/);
    expect(JSON.parse(sql('set role service_role; select public.read_daily_pipeline_health();'))).toEqual({status:'degraded',failingChecks:['receipt_missing']});
    const health = () => JSON.parse(sql('set role service_role; select public.read_daily_pipeline_health();'));
    sql(`insert into recap_internal.daily_pipeline_receipts(utc_day,morning,evening)
      select day::date,'{"failures":[],"private":"not exposed"}','{"failures":["filesystem_storage"],"filesystem_bytes":299999999}'
      from generate_series(current_date-1,current_date,interval '1 day') day;`);
    expect(health()).toEqual({status:'degraded',failingChecks:['filesystem_storage']});
    sql(`update recap_internal.daily_pipeline_receipts set evening='{"failures":[]}';`);
    expect(health()).toEqual({status:'ok',failingChecks:[]});
  });
});

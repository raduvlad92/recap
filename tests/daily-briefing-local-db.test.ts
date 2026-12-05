import { execFile, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { composeDailyBriefing } from '../netlify/functions/_shared/daily-briefing';
const available = ['initdb', 'pg_ctl', 'psql'].every(bin => { try { execFileSync(bin, ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } });
const q = (s: string) => "'" + s.replaceAll("'", "''") + "'", j = (v: unknown) => q(JSON.stringify(v)) + '::jsonb';
const owner = 'daily-fixture-owner', stranger = 'daily-fixture-other';
const pipelineChannel = 'UCeeFfhMcJa1kjtfZAGskOCA';
const pipelineVideo = 'abcdEFGH123';
const pipelineFinding = 'The AeroBox has a removable filter.';
const pipelineQuote = 'AeroBox has a removable filter. It can be cleaned separately.';
const pipelineHash = createHash('sha256').update(pipelineQuote.replace('. It', '.\nIt')).digest('hex');
const continuityMigration = '20261031013730_daily_briefing_continuity.sql';
const ownerPilotMigration = '20261202164215_owner_daily_briefing_pilot.sql';
const content = 'The AeroBox device uses less power in the reported test. This is a bounded fixture and not a real source.';
const hash = createHash('sha256').update(content).digest('hex');
const finding = { text: 'The AeroBox device uses less power in the reported test.', evidenceQuote: 'The AeroBox device uses less power in the reported test.' };
const record = { id: 'daily-fixture-video', sourceId: 'daily-fixture-source', title: 'Fixture video', url: 'https://www.youtube.com/watch?v=abcdEFGH123', publishedAt: '2026-10-30T22:00:00Z', content, contentKind: 'transcript', format: 'video', isSample: false,
  videoFormat: { kind: 'regular' }, topics: ['Devices'], brands: [], videoKeywords: [{ label: 'AeroBox', ranges: [] }], keywordContentHash: hash,
  videoSummary: { ruleVersion: 'takeaways-v1', status: 'ready', captionHash: hash, timingBasis: 'none' }, videoHighlights: [{ text: finding.text }], references: [], insights: [], sponsors: [], contributorIds: [] };
const workspace = { version: 1, followedSourceIds: ['daily-fixture-source'], customSources: [{ id: 'daily-fixture-source', name: 'Fixture source', platform: 'YouTube', url: 'https://www.youtube.com/@daily-fixture', status: 'ready' }], importedUpdates: [], savedUpdateIds: [], readLaterIds: [],
  settings: { interests: ['Devices'], interfaceLanguage: 'en', recapLanguage: 'de', timezone: 'UTC', deliveryTime: '23:59', emailReminder: false } };

describe.skipIf(!available)('persisted daily briefings, disposable PostgreSQL', () => {
  let root: string, args: string[], started = false, cutoff: string, periodStart: string, day: string, sourcePublished: string;
  const sql = (s: string) => execFileSync('psql', args, { input: s, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  const service = (s: string) => sql('set role service_role;' + s), data = (s: string) => JSON.parse(service(s) || 'null');
  const candidate = () => data(`select public.list_daily_briefing_candidates(null,50)->0;`);
  const claim = (c = candidate()) => data(`select public.claim_daily_briefing(${q(owner)},${q(c.generation)},${q(c.workspaceRevision)},${q(day)},${q(cutoff)},${q(periodStart)});`);
  const finish = (c: any, result = composeDailyBriefing(c.input)) => data(`select to_jsonb(public.finish_daily_briefing(${q(c.id)},${q(c.leaseToken)},${q(result.status)},${j(result.snapshot)},${j(result.findingKeys)}));`);
  const own = (s: string, id = owner) => sql(`set role authenticated;set request.jwt.claims=${q(JSON.stringify({ sub: id, role: 'authenticated' }))};` + s);
  beforeAll(() => {
    root = mkdtempSync('/tmp/rcdaily-'); mkdirSync(join(root, 'socket'));
    execFileSync('initdb', ['-D', join(root, 'data'), '-A', 'trust', '-U', 'postgres', '--no-locale', '-E', 'UTF8'], { stdio: 'ignore' });
    execFileSync('pg_ctl', ['-D', join(root, 'data'), '-l', join(root, 'postgres.log'), '-o', `-k ${join(root, 'socket')} -h '' -p 55567`, 'start'], { stdio: 'ignore' }); started = true;
    args = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', join(root, 'socket'), '-p', '55567', '-U', 'postgres', '-d', 'postgres'];
    sql(`create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create function auth.jwt()returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb;$$;grant usage on schema public,auth to anon,authenticated,service_role;alter default privileges in schema public grant all on tables to service_role;`);
    const dir = new URL('../supabase/migrations/', import.meta.url);
    for (const name of readdirSync(dir).filter(x => x.endsWith('.sql') && (x <= '20261031002813_daily_briefings.sql' || x === continuityMigration)).sort()) sql(readFileSync(new URL(name, dir), 'utf8'));
    // Fixture for the already installed, private collection pilot identity.
    sql(`create schema if not exists recap_internal;
      grant usage on schema recap_internal to service_role;
      create table recap_internal.hourly_youtube_pilot(singleton boolean primary key, reader_id text not null);
      insert into public.reader_workspaces(user_id,state) values(${q(owner)},${j(workspace)});
      insert into public.daily_briefing_schedules(reader_id) values(${q(owner)});
      insert into public.reader_collection_policies(user_id,enabled) values(${q(owner)},true);
      insert into recap_internal.hourly_youtube_pilot values(true,${q(owner)});
      update public.daily_briefing_control set enabled=true;`);
    const pilotMigration = new URL(ownerPilotMigration, dir);
    const pilotSource = readFileSync(pilotMigration, 'utf8');
    const pilotDigest = createHash('sha256').update(pilotSource).digest('hex');
    const prepareMigration = fileURLToPath(new URL('../scripts/prepare-reviewed-release-migration.mjs', import.meta.url));
    const journaled = execFileSync(process.execPath, [prepareMigration, fileURLToPath(pilotMigration), pilotDigest], { encoding: 'utf8' });
    sql(`create schema supabase_migrations;
      create table supabase_migrations.schema_migrations(version text primary key,name text,statements text[]);`);
    sql(journaled.replace(/\ncommit;\s*$/u, '\nrollback;\n'));
    expect(sql(`select to_regclass('recap_internal.daily_briefing_pilot') is null
      and not exists(select 1 from supabase_migrations.schema_migrations);`)).toBe('t');
    sql(journaled);
    expect(sql(`select encode(sha256(convert_to(statements[1],'UTF8')),'hex')
      from supabase_migrations.schema_migrations where version='20261202164215';`)).toBe(pilotDigest);
    for (const migration of ['0001_pipeline_foundation.sql', '0002_pipeline_reader_snapshots.sql']) {
      sql(readFileSync(new URL('../pipeline/db/migrations/' + migration, import.meta.url), 'utf8'));
    }
    expect(candidate()).toMatchObject({ readerId: owner });
    cutoff = sql(`select to_char(clock_timestamp()at time zone'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');`);
    periodStart = new Date(Date.parse(cutoff) - 86400000).toISOString(); day = cutoff.slice(0, 10); sourcePublished = new Date(Date.parse(cutoff) - 3600000).toISOString();
  }, 40000);
  beforeEach(() => {
    sql(`delete from public.pipeline_videos;
      update public.pipeline_services set enabled=false where name='recap';
      truncate public.social_collection_deliveries,public.social_collection_items,public.social_collection_jobs,public.social_collection_consumers,public.social_collection_sources cascade;
      truncate public.collection_jobs cascade;truncate public.collection_budget_reservations cascade;
      update public.social_collection_platforms set enabled=false;
      truncate public.reader_workspaces cascade;truncate public.reader_source_updates cascade;truncate public.reader_collection_policies cascade;truncate public.admin_analysis_reviews cascade;
      update public.daily_briefing_control set enabled=true;
      insert into public.reader_workspaces(user_id,state)values(${q(owner)},${j(workspace)}),(${q(stranger)},${j(workspace)});
      insert into public.reader_collection_policies(user_id,enabled)values(${q(owner)},true);
      insert into public.daily_briefing_schedules(reader_id,starts_at,settings_changed_at)values(${q(owner)},clock_timestamp()-interval'3 days',clock_timestamp()-interval'3 days');
      insert into recap_internal.daily_briefing_pilot(reader_id,starts_at) values(${q(owner)},clock_timestamp()-interval'3 days');
      insert into public.reader_source_updates(user_id,id,source_id,collection_id,published_at,record)
       values(${q(owner)},'daily-fixture-video','daily-fixture-source','fixture',${q(sourcePublished)},${j({ ...record, publishedAt: sourcePublished })});
      insert into public.admin_analysis_reviews(user_id,update_id,source_id,content_hash,kind,dedupe_key,source_snapshot,proposal,reason,provenance)
       values(${q(owner)},'daily-fixture-video','daily-fixture-source',${q(hash)},'recap','daily-native-fixture',${j({ ...record, publishedAt: sourcePublished })},${j({ highlights: [finding] })},'Disposable pending evidence fixture','{}');
      select public.admin_decide_analysis_review(id,updated_at,'disposable-fixture-admin','approve',null)from public.admin_analysis_reviews where dedupe_key='daily-native-fixture';
      insert into public.reader_collection_checks(user_id,source_id,source_name,source_url,platform,status,started_at,finished_at)
       values(${q(owner)},'daily-fixture-source','Fixture source','https://www.youtube.com/@daily-fixture','YouTube','unchanged',${q(sourcePublished)},${q(sourcePublished)});`);
    cutoff = sql(`select to_char(clock_timestamp()at time zone'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');`);
    periodStart = new Date(Date.parse(cutoff) - 86400000).toISOString(); day = cutoff.slice(0, 10);
  });
  afterAll(() => { if (started) execFileSync('pg_ctl', ['-D', join(root, 'data'), 'stop', '-m', 'immediate'], { stdio: 'ignore' }); if (root) rmSync(root, { recursive: true, force: true }); });
  it('freezes exact current approved findings and leaves raw archives unchanged', () => {
    const before = service(`select record::text from public.reader_source_updates where user_id=${q(owner)};`), c = claim();
    expect(c.input.updates[0].findings[0]).toMatchObject({ text: finding.text, citation: { contentHash: hash, evidenceQuote: finding.evidenceQuote } });
    expect(c.input.sources[0].state).toBe('checked'); expect(finish(c)).toBe(c.id);
    expect(service(`select record::text from public.reader_source_updates where user_id=${q(owner)};`)).toBe(before);
    expect(data(`select snapshot from public.daily_briefings where id=${q(c.id)};`).languageMode).toBe('original_approved_wording');
  });
  function seedPipeline() {
    sql(`update public.reader_workspaces set state=jsonb_set(state,'{customSources,0,url}',${j('https://www.youtube.com/channel/' + pipelineChannel)}) where user_id=${q(owner)};
      insert into public.pipeline_videos(video_id,channel_id,title,url,published_at,discovered_at,is_short) values
        (${q(pipelineVideo)},${q(pipelineChannel)},'v2 fixture video',${q(record.url)},${q(sourcePublished)},${q(sourcePublished)},false),
        ('abcdefghijk','UChIs72whgZI9w6d6FhwGGHA','Unfollowed fixture','https://www.youtube.com/watch?v=abcdefghijk',${q(sourcePublished)},${q(sourcePublished)},false);
      insert into public.pipeline_transcripts(video_id,status,segments,segment_count,char_count,text_sha256,ready_at,updated_at) values
        (${q(pipelineVideo)},'ready','[{"i":1,"start":15,"text":"AeroBox has a removable filter."},{"i":2,"start":21,"text":"It can be cleaned separately."}]',
          2,61,${q(pipelineHash)},${q(sourcePublished)},${q(sourcePublished)});
      insert into public.pipeline_takeaways(video_id,version,position,text,segment_from,segment_to,quote,start_seconds,created_at) values
        (${q(pipelineVideo)},'tk1',1,${q(pipelineFinding)},1,2,${q(pipelineQuote)},15,${q(sourcePublished)}),
        (${q(pipelineVideo)},'tk1',2,'A statement awaiting a decision.',1,2,${q(pipelineQuote)},15,${q(sourcePublished)}),
        (${q(pipelineVideo)},'tk1',3,'A checked statement with stale evidence.',1,2,'A different quote entirely.',15,${q(sourcePublished)});
      insert into public.pipeline_keywords(video_id,version,name,kind,relevance,segments,created_at) values
        (${q(pipelineVideo)},'kw1','AeroBox','topic',1,array[1],${q(sourcePublished)}),
        (${q(pipelineVideo)},'kw1','separately','other',0.5,array[2],${q(sourcePublished)});
      insert into public.pipeline_verdicts(item_type,item_id,video_id,checker_version,verdict,created_at)
        select 'takeaway',id,video_id,'ck1',case when position=2 then 'borderline' else 'pass' end,${q(sourcePublished)}::timestamptz from public.pipeline_takeaways
        union all select 'keyword',id,video_id,'ck1',case when name='AeroBox' then 'pass' else 'borderline' end,${q(sourcePublished)}::timestamptz from public.pipeline_keywords;`);
  }
  const cards = (reader = owner) => data(`select public.pipeline_reader_cards(${q(reader)});`);
  const togglePipeline = (enabled: boolean) => sql(`update public.pipeline_services set enabled=${enabled} where name='recap';`);
  it('keeps both paths on the old mode by default and finishes a legacy claim made before the switch', () => {
    seedPipeline();
    expect(cards()).toEqual({ enabled: false, videos: [] });
    const old = claim();
    expect(old.input.pipeline).toBeUndefined();
    expect(old.input.updates[0].findings[0].text).toBe(finding.text);
    togglePipeline(true);
    expect(finish(old)).toBe(old.id);
    expect(data(`select snapshot->>'pipeline' from public.daily_briefings where id=${q(old.id)};`)).toBeNull();
  });
  it('uses the same published, followed evidence in cards and the new snapshot and preserves it after rollback', () => {
    seedPipeline(); togglePipeline(true);
    expect(cards().videos).toHaveLength(1);
    expect(cards().videos[0]).toMatchObject({ videoId: pipelineVideo, takeaways: [{ text: pipelineFinding }], keywords: ['AeroBox'] });
    expect(cards(stranger).videos).toEqual([]);
    expect(() => own(`select public.pipeline_reader_cards(${q(owner)});`, stranger)).toThrow();
    const c = claim();
    expect(c.input.pipeline).toBe('v2');
    expect(c.input.sources[0].state).toBe('unknown');
    expect(c.input.updates).toHaveLength(1);
    expect(c.input.updates[0]).toMatchObject({ updateId: cards().videos[0].updateId, topics: ['AeroBox'], findings: [{ text: pipelineFinding, citation: {
      contentHash: pipelineHash, evidenceQuote: pipelineQuote, pipelineV2: { videoId: pipelineVideo, version: 'tk1', checkerVersion: 'ck1', segmentFrom: 1, segmentTo: 2 },
    } }] });
    const result = composeDailyBriefing(c.input);
    expect(result.snapshot.topics[0].title).toBe('AeroBox');
    togglePipeline(false);
    expect(cards().enabled).toBe(false);
    expect(finish(c, result)).toBe(c.id);
    expect(data(`select snapshot from public.daily_briefings where id=${q(c.id)};`)).toEqual(result.snapshot);
  });
  it('excludes checker work after cutoff and refuses a superseded v2 citation at finish', () => {
    seedPipeline(); togglePipeline(true);
    sql(`update public.pipeline_verdicts set owner_decision='approve',owner_decided_at=${q(new Date(Date.parse(cutoff) + 60_000).toISOString())}
      where item_type='takeaway' and verdict='borderline';`);
    const c = claim();
    expect(c.input.updates[0].findings.map((item: typeof finding) => item.text)).toEqual([pipelineFinding]);
    sql(`update public.pipeline_verdicts set owner_decision='reject', owner_decided_at=clock_timestamp()
      where item_type='takeaway' and verdict='pass';`);
    expect(() => finish(c)).toThrow(/Published v2 daily source changed/);
    expect(service('select count(*) from public.daily_briefings;')).toBe('0');
  });
  it('does not consume unapproved or stale-hash source text', () => {
    sql('delete from public.admin_analysis_reviews;');
    const c = claim(); expect(c.input.updates[0].findings).toEqual([]); expect(composeDailyBriefing(c.input).status).toBe('awaiting_review');
  });
  it('allows only one active claim and one permanent briefing for the logical date', () => {
    const c = claim(); expect(claim()).toBeNull(); finish(c); expect(claim()).toBeNull();
    expect(service('select count(*)from public.daily_briefings;')).toBe('1');
    expect(() => finish(c)).toThrow();
  });
  it('recovers the same frozen claim after lease expiry without rereading inputs', () => {
    const c = claim(); sql(`update public.daily_briefing_jobs set lease_until=clock_timestamp()-interval'1 second';update public.reader_workspaces set state=jsonb_set(state,'{settings,interests}','["Changed"]')where user_id=${q(owner)};`);
    const next = claim(); expect(next.id).toBe(c.id); expect(next.leaseToken).not.toBe(c.leaseToken); expect(next.input).toEqual(c.input); expect(() => finish(c)).toThrow(); finish(next);
  });
  it('rejects invented wording even when it retains a real citation', () => {
    const c = claim(), output = composeDailyBriefing(c.input); output.snapshot.topics[0].points[0].text = 'An unsupported invented conclusion.';
    expect(() => finish(c, output)).toThrow(); expect(service('select count(*)from public.daily_briefings;')).toBe('0');
  });
  it('rejects a false complete source count and altered inventory links', () => {
    const c = claim(), output = composeDailyBriefing(c.input); output.snapshot.coverage.checkedSources = 999;
    expect(() => finish(c, output)).toThrow();
    const changed = composeDailyBriefing(c.input); changed.snapshot.allUpdates[0].url = 'https://unrelated.example/item';
    expect(() => finish(c, changed)).toThrow();
  });
  it('preserves a crashed earlier day and carries its source forward after a multi-day outage', () => {
    const currentCutoff=cutoff,currentDay=day,currentStart=periodStart;
    const oldCutoff=new Date(Date.parse(cutoff)-2*86400000).toISOString(),oldStart=new Date(Date.parse(cutoff)-3*86400000).toISOString(),oldPublication=new Date(Date.parse(oldCutoff)-3600000).toISOString();
    sql(`update public.reader_source_updates set published_at=${q(oldPublication)},record=jsonb_set(record,'{publishedAt}',${j(oldPublication)});`);
    const c=candidate(),old=data(`select public.claim_daily_briefing(${q(owner)},${q(c.generation)},${q(c.workspaceRevision)},${q(oldCutoff.slice(0,10))},${q(oldCutoff)},${q(oldStart)});`);
    expect(old.input.updates).toHaveLength(1);
    sql(`update public.daily_briefing_jobs set lease_until=clock_timestamp()-interval'1 second';`);
    const latest=data(`select public.claim_daily_briefing(${q(owner)},${q(c.generation)},${q(c.workspaceRevision)},${q(currentDay)},${q(currentCutoff)},${q(currentStart)});`);
    expect(latest.input.updates[0].findings).toHaveLength(1);
    expect(service(`select state from public.daily_briefing_jobs where id=${q(old.id)};`)).toBe('failed');
    expect(data(`select published_at from public.daily_briefings where id=${q(old.id)};`)).toBeNull();
    expect(()=>finish(old)).toThrow();finish(latest);
  });
  it('keeps updates between an early cycle and the next scheduled period without repeating consumed findings', () => {
    const early=claim();finish(early);
    const saved=data(`select snapshot from public.daily_briefings where id=${q(early.id)};`);
    expect(service('select count(*)from public.daily_briefing_consumed_findings;')).toBe('1');
    // A native early cycle has already consumed today's slot. The pure input
    // function can evaluate the following scheduled window without moving the
    // database clock or bypassing claim's future-cutoff guard.
    const nextStart=new Date(Date.parse(cutoff)+6*3600000).toISOString(),nextCutoff=new Date(Date.parse(cutoff)+30*3600000).toISOString();
    const gapAt=new Date(Date.parse(cutoff)+2*3600000).toISOString();
    const gapRecord={...record,id:'daily-gap-video',publishedAt:gapAt,videoSummary:undefined,videoHighlights:[]};
    sql(`insert into public.reader_source_updates(user_id,id,source_id,collection_id,published_at,updated_at,record)
      values(${q(owner)},'daily-gap-video','daily-fixture-source','fixture',${q(gapAt)},${q(gapAt)},${j(gapRecord)});
      update public.reader_source_updates set record=jsonb_set(record,'{summary}','"Metadata refreshed after the early cycle"')where user_id=${q(owner)}and id='daily-fixture-video';`);
    const next=data(`select public.daily_briefing_input(${q(owner)},${q(nextStart)},${q(nextCutoff)},${q(nextCutoff.slice(0,10))});`);
    expect(next.periodStart).not.toBe(early.input.periodStart);
    expect(next.updates).toHaveLength(1);
    expect(next.updates[0]).toMatchObject({updateId:'daily-gap-video',lateArrival:true,state:'awaiting_review',findings:[]});
    expect(next.updates.some((u:any)=>u.updateId==='daily-fixture-video')).toBe(false);
    expect(composeDailyBriefing(next).snapshot.topics).toEqual([]);
    expect(service('select count(*)from public.daily_briefing_consumed_findings;')).toBe('1');
    expect(data(`select snapshot from public.daily_briefings where id=${q(early.id)};`)).toEqual(saved);
  });
  it.each([
    { floor: '72-hour lookback', switchOnHours: 120, excludedHours: 73, includedHours: 71 },
    { floor: 'switch-on cutoff', switchOnHours: 48, excludedHours: 49, includedHours: 47 },
  ])('uses the $floor after a three-week gap', ({ switchOnHours, excludedHours, includedHours }) => {
    const hoursBeforeCutoff = (hours: number) => new Date(Date.parse(cutoff) - hours * 3600000).toISOString();
    const previousCutoff = hoursBeforeCutoff(21 * 24);
    sql(`update recap_internal.daily_briefing_pilot set starts_at=${q(hoursBeforeCutoff(switchOnHours))};
      update public.daily_briefing_schedules set last_cutoff_at=${q(previousCutoff)},last_local_date=${q(previousCutoff.slice(0, 10))};
      insert into public.daily_briefings(reader_id,local_date,period_start,cutoff_at,status,snapshot,workspace_revision,generation)
      select s.reader_id,s.last_local_date,s.last_cutoff_at-interval '24 hours',s.last_cutoff_at,
        'awaiting_review','{"version":1,"topics":[],"allUpdates":[],"coverage":{}}',w.updated_at,s.generation
      from public.daily_briefing_schedules s join public.reader_workspaces w on w.user_id=s.reader_id;`);

    for (const [id, hours] of [['old-backlog', 20 * 24], ['before-floor', excludedHours], ['recent-late', includedHours]] as const) {
      const publishedAt = hoursBeforeCutoff(hours), source = { ...record, id, publishedAt };
      sql(`insert into public.reader_source_updates(user_id,id,source_id,collection_id,published_at,record)
        values(${q(owner)},${q(id)},'daily-fixture-source','fixture',${q(publishedAt)},${j(source)});
        insert into public.admin_analysis_reviews(user_id,update_id,source_id,content_hash,kind,dedupe_key,source_snapshot,proposal,reason,provenance)
        values(${q(owner)},${q(id)},'daily-fixture-source',${q(hash)},'recap',${q(id)},${j(source)},${j({ highlights: [finding] })},'Disposable gap fixture','{}');
        select public.admin_decide_analysis_review(id,updated_at,'disposable-fixture-admin','approve',null)
        from public.admin_analysis_reviews where dedupe_key=${q(id)};`);
    }

    const archive = () => service('select jsonb_agg(record order by id)::text from public.reader_source_updates;');
    const history = () => service(`select to_jsonb(b)::text from public.daily_briefings b where cutoff_at=${q(previousCutoff)};`);
    const archiveBefore = archive(), historyBefore = history();
    cutoff = sql(`select to_char(clock_timestamp()at time zone'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');`);
    periodStart = hoursBeforeCutoff(24); day = cutoff.slice(0, 10);
    const claimed = claim(), result = composeDailyBriefing(claimed.input);
    expect(result.snapshot.allUpdates.map(update => [update.updateId, update.lateArrival])).toEqual([
      ['daily-fixture-video', false], ['recent-late', true],
    ]);
    expect(result.snapshot.topics.flatMap(topic => topic.points.flatMap(point => point.citations.map(citation => citation.updateId)))).toEqual([
      'daily-fixture-video', 'recent-late',
    ]);
    expect(result.snapshot.coverage).toMatchObject({ availableUpdates: 2, includedUpdates: 2, omittedUpdates: 0 });
    expect(finish(claimed, result)).toBe(claimed.id);
    expect(archive()).toBe(archiveBefore);
    expect(history()).toBe(historyBefore);
  });
  it.each([{outcome:'completed',state:'unknown',reason:'empty_or_unusable_response'}, {outcome:'failed',state:'failed',reason:'provider_failed'}])('reads real $outcome social-job coverage without a state-variable conflict', ({outcome,state,reason}) => {
    const socialSource={id:'daily-fixture-x',name:'Fixture X source',platform:'X',url:'https://x.com/dailyfixture',status:'ready'};
    sql(`update public.reader_workspaces set state=${j({...workspace,followedSourceIds:[...workspace.followedSourceIds,socialSource.id],customSources:[...workspace.customSources,socialSource]})} where user_id=${q(owner)};
      update public.social_collection_platforms set enabled=true,actor_id='ActorDaily123',build_id='BuildDaily123',build_number='1.2.3',apify_user_id='UserDaily123',pricing_fingerprint=repeat('a',64),reviewed_at=clock_timestamp()where platform='X';`);
    service('select public.sync_social_collection_sources();');
    const job=data('select public.claim_social_collection_job(true);');
    expect(job.source_key).toBe('x.com/dailyfixture');
    service(`select public.mark_social_collection_launch(${q(job.id)},${q(job.lease_token)});
      select public.record_social_collection_run(${q(job.id)},${q(job.lease_token)},'RunDaily123','DatasetDaily123');
      select public.finish_social_collection_job(${q(job.id)},${q(job.lease_token)},'[]',${j({status:state,complete:false,returned:0,accepted:0,rejected:{},reason})},.001,true,${outcome==='failed'?q(reason):'null'});`);
    cutoff=sql(`select to_char(clock_timestamp()at time zone'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"');`);
    periodStart=new Date(Date.parse(cutoff)-86400000).toISOString();day=cutoff.slice(0,10);
    const c=claim();
    expect(c.input.sources.find((source:any)=>source.sourceId===socialSource.id)).toMatchObject({platform:'X',state,reason});
    expect(finish(c)).toBe(c.id);
  });
  it('keeps saved wording immutable and stores failure as unpublished, never quiet', () => {
    const c = claim(); service(`select public.fail_daily_briefing(${q(c.id)},${q(c.leaseToken)},'daily_source_changed');`);
    const b = data(`select to_jsonb(b)from public.daily_briefings b where id=${q(c.id)};`);
    expect(b.status).toBe('failed'); expect(b.published_at).toBeNull(); expect(b.snapshot.topics).toEqual([]);
    expect(b.snapshot.coverage.pendingReviewUpdates).toBe(0);
    expect(() => service(`update public.daily_briefings set snapshot=jsonb_set(snapshot,'{notice}','"A silent rewrite"')where id=${q(c.id)};`)).toThrow();
  });
  it('rechecks source changes and approval withdrawal before publication', () => {
    const c = claim(); sql(`update public.reader_source_updates set record=jsonb_set(record,'{content}','"A changed original text invalidates the old approved finding."');`); expect(() => finish(c)).toThrow();
  });
  it('keeps daily history isolated from other readers and denies public/reader writes', () => {
    const c = claim(); finish(c);
    expect(own('select count(*)from public.daily_briefings;')).toBe('1'); expect(own('select count(*)from public.daily_briefings;', stranger)).toBe('0');
    expect(() => sql('set role anon;select*from public.daily_briefings;')).toThrow();
    expect(() => own(`update public.daily_briefings set snapshot='{}';`)).toThrow();
    expect(() => own(`select public.list_daily_briefing_candidates();`)).toThrow();
    expect(() => own(`select public.read_owner_daily_briefing_schedule(${q(owner)});`)).toThrow();
  });
  it('deletes content while retaining the logical-day tombstone against resurrection', () => {
    const c = claim(); finish(c); const created = service(`select created_at::text from public.daily_briefings where id=${q(c.id)};`);
    service(`select public.delete_daily_briefing(${q(owner)},${q(c.id)},${q(created)});`);
    expect(own('select count(*)from public.daily_briefings;')).toBe('0');
    expect(data(`select snapshot from public.daily_briefings where id=${q(c.id)};`)).toEqual({}); expect(claim()).toBeNull();
    expect(data(`select input from public.daily_briefing_jobs where id=${q(c.id)};`)).toEqual({});
    expect(() => service(`select public.delete_daily_briefing(${q(stranger)},${q(c.id)},${q(created)});`)).toThrow();
  });
  it('atomic reset rotates generation and prevents an already claimed result from publishing', () => {
    const c = claim(), before = candidate().generation, revision = service(`select updated_at::text from public.reader_workspaces where user_id=${q(owner)};`);
    own(`select public.clear_reader_workspace(${q(revision)},${j(workspace)});`);
    expect(candidate().generation).not.toBe(before); expect(() => finish(c)).toThrow(); expect(service('select count(*)from public.daily_briefings;')).toBe('0');
  });
  it('bookmark changes preserve generation while delivery-time changes affect future unclaimed cycles', () => {
    const before = candidate(); sql(`update public.reader_workspaces set state=jsonb_set(state,'{savedUpdateIds}','["saved"]')where user_id=${q(owner)};`);
    expect(candidate().generation).toBe(before.generation); expect(candidate().settingsChangedAt).toBe(before.settingsChangedAt);
    sql(`update public.reader_workspaces set state=jsonb_set(state,'{settings,deliveryTime}','"12:00"')where user_id=${q(owner)};`);
    expect(candidate().generation).toBe(before.generation); expect(candidate().settingsChangedAt).not.toBe(before.settingsChangedAt); expect(claim()).toBeNull();
  });
  it('pauses claims under the independent global control without altering collection or model gates', () => {
    sql('update public.daily_briefing_control set enabled=false;'); expect(data('select public.list_daily_briefing_candidates();')).toEqual([]);
    expect(service('select enabled from public.reader_collection_policies;')).toBe('t');
  });
  it('only admits the enrolled reader and refuses a cutoff before enrollment', () => {
    sql(`insert into public.reader_collection_policies(user_id,enabled) values(${q(stranger)},true);
      insert into public.daily_briefing_schedules(reader_id,starts_at,settings_changed_at)
      values(${q(stranger)},clock_timestamp()-interval'3 days',clock_timestamp()-interval'3 days');`);
    const candidates = data('select public.list_daily_briefing_candidates();');
    expect(candidates.map((row: { readerId: string }) => row.readerId)).toEqual([owner]);
    expect(data(`select public.read_owner_daily_briefing_schedule(${q(owner)});`)).toEqual({ enabled: true, lastLocalDate: null });
    expect(data(`select public.read_owner_daily_briefing_schedule(${q(stranger)});`)).toBeNull();
    expect(data(`select public.claim_daily_briefing(s.reader_id,s.generation,w.updated_at,${q(day)},${q(cutoff)},${q(periodStart)})
      from public.daily_briefing_schedules s join public.reader_workspaces w on w.user_id=s.reader_id
      where s.reader_id=${q(stranger)};`)).toBeNull();
    sql('update recap_internal.daily_briefing_pilot set starts_at=clock_timestamp();');
    expect(claim()).toBeNull();
    expect(service('select count(*) from public.daily_briefing_jobs;')).toBe('0');
  });
  it('serializes two simultaneous claims without duplicate reservations or outputs', async () => {
    const c = candidate(), query = `set role service_role;select public.claim_daily_briefing(${q(owner)},${q(c.generation)},${q(c.workspaceRevision)},${q(day)},${q(cutoff)},${q(periodStart)});`;
    const run = () => new Promise<string>((resolve, reject) => execFile('psql', [...args, '-c', query], (error, stdout) => error ? reject(error) : resolve(stdout.trim())));
    const results = await Promise.all([run(), run()]); expect(results.filter(x => x !== '' && x !== 'null')).toHaveLength(1);
    expect(service('select count(*)from public.daily_briefing_jobs;')).toBe('1');
  });
});

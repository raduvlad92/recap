import { readFileSync, readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { journaledMigration } from '../scripts/cloudflare-release-migrations.mjs';
import { executionFlags, planRelease, runRelease } from '../scripts/cloudflare-release-state.mjs';
import { ReaderReleaseDb, jsonSql, quote, readerSources, sha256 } from './helpers/reader-release-db.mjs';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const scalarFile = '20261204010457_scalar_analysis_status_updates.sql';
const carryFile = '20261204010458_checked_release_youtube_pilot_restore.sql';
const reader = 'private-fixture-reader';
const previous = 'a'.repeat(40);
const target = 'b'.repeat(40);
const versions = { jobs:'11111111-1111-4111-8111-111111111111', web:'22222222-2222-4222-8222-222222222222' };
const channels = ['UCdBK94H6oZT2Q7l0-b0xmMg','UCeeFfhMcJa1kjtfZAGskOCA','UChIs72whgZI9w6d6FhwGGHA'];
const flags = Object.fromEntries(executionFlags.map(flag => [flag,
  String(['APIFY_RUNTIME_ENABLED','HOURLY_COLLECTION_ENABLED','DAILY_BRIEFING_ENABLED'].includes(flag))]));
const readFile = name => readFileSync(new URL(name,migrations),'utf8');

describe('checked release and recurring pilot on PostgreSQL 17', () => {
  let server, baseline;
  beforeAll(() => {
    server = new ReaderReleaseDb();
    baseline = server.fresh();
    for (const sql of readerSources()) server.sql(baseline,sql);
    for (const file of readdirSync(migrations).filter(file => file.endsWith('.sql') && file >= '20261111023125' && file < scalarFile).sort()) {
      server.sql(baseline,readFile(file));
    }
  }, 45_000);
  afterAll(() => server?.close());

  function fixture({ state = 'recurring', paused = false, rehearsal = false } = {}) {
    const database = server.fresh(baseline);
    const sql = query => server.sql(database,query);
    const service = query => sql('set role service_role; ' + query);
    const query = expression => JSON.parse(service('select '+expression));
    const status = () => query('public.read_hosting_release_pilot_status()');
    const receipt = () => JSON.parse(sql('select to_jsonb(p) from recap_internal.hourly_youtube_pilot p where singleton'));
    const ledger = () => sql('select coalesce(jsonb_agg(to_jsonb(r) order by id),\'[]\') from public.collection_budget_reservations r');
    const files = [scalarFile,carryFile].map(file => {
      const digest = sha256(readFile(file));
      return { file, version:file.slice(0,14), digest, apply:journaledMigration(file,readFile(file),digest) };
    });
    if (rehearsal) {
      // Both ordered files are exercised in one transaction on the deployed
      // schema, then independently journaled as they would be for release.
      sql('begin;\n'+files.map(({apply}) => apply.replace(/^begin;\n/u,'').replace(/\ncommit;\s*$/u,'')).join('\n')+'\nrollback;');
      expect(sql("select to_regprocedure('public.read_hosting_release_pilot_status(boolean)') is null")).toBe('t');
    }
    for (const {apply} of files) sql(apply);
    if (rehearsal) {
      for (const {version,digest} of files) expect(sql(`
        select cardinality(statements),encode(sha256(convert_to(statements[1],'UTF8')),'hex')
        from supabase_migrations.schema_migrations where version=${quote(version)}
      `)).toBe('1|'+digest);
    }
    sql(`update public.hosting_runtime_control set owner='cloudflare', epoch=23, release=${quote(previous)},
      old_host_fenced=true, paused=${paused}, release_revision=${quote(versions.jobs)} where singleton;`);
    if (state !== 'absent') {
      const follows = channels.map((_,index) => 'fixture-source-'+index);
      const workspace = {version:1, followedSourceIds:follows, customSources:[],
        importedUpdates:[], savedUpdateIds:[], readLaterIds:[], settings:{}};
      sql(`
        insert into public.reader_workspaces(user_id,state) values(${quote(reader)},${jsonSql(workspace)});
        insert into public.reader_collection_policies(user_id,enabled,provider_enabled,daily_limit_usd,lifetime_limit_usd)
          values(${quote(reader)},true,true,.1,1);
        insert into public.reader_collection_source_state(user_id,source_id,channel_id,fingerprint)
          values ${channels.map((channel,index) =>
            `(${quote(reader)},${quote(follows[index])},${quote(channel)},'fixture-fingerprint-${index}')`).join(',')};
        insert into recap_internal.hourly_youtube_pilot(reader_id,epoch,release,channel_ids,envelope_id,proof_day,recurring)
          select ${quote(reader)},23,${quote(previous)},array[${channels.map(quote).join(',')}],r.id,date '2026-12-01',${state === 'recurring'}
          from public.reserve_collection_budget('hourly.youtube-tech-pilot.v1',2.50,'envelope') r;
        update public.reader_collection_policies set daily_limit_usd=.20,lifetime_limit_usd=3.50;
        insert into public.daily_briefing_schedules(reader_id,enabled) values(${quote(reader)},true);
        insert into recap_internal.daily_briefing_pilot(reader_id) values(${quote(reader)});
        update public.daily_briefing_control set enabled=true;
      `);
    }

    const artifact = { release:target,mode:'active',
      hashes:{web:'c'.repeat(64),jobs:'d'.repeat(64),sourceWorker:'e'.repeat(64),sourceContainer:'f'.repeat(64)} };
    const plan = planRelease(artifact,{ ...status(), domain:'recap.filternode.dev',sourceVerified:true,
      sourcePin:{version:versions.jobs,image:'0'.repeat(64),workerHash:artifact.hashes.sourceWorker,
        containerHash:artifact.hashes.sourceContainer,enabled:true},
      workers:Object.fromEntries(Object.entries(versions).map(([kind,version]) => [kind,
        {version,mode:'active',release:previous,sourceVerified:true,bindingsHash:'1'.repeat(64),flags}])) });
    const resumeQuery = (expected, revision, nonce) => `select public.resume_hosting_release_with_pilot_checked(
      ${expected.epoch},${quote(expected.release)},${quote(revision)},${quote(nonce)},${jsonSql(plan.pilot)});`;
    const resume = (...args) => JSON.parse(service(resumeQuery(...args)));
    const calls = [];
    let journal;
    const api = {
      assertCheckedRelease:async release => expect(release).toBe(target),
      preflight:async () => expect(status().control.release).toBe(previous),
      status,
      quiesce:(expected,nonce) => query(`public.quiesce_hosting_release_checked(
        ${expected.epoch},${quote(expected.release)},${quote(expected.revision)},${quote(nonce)})`),
      upload:async () => versions,
      transfer:(expected,release,revision,nonce) => query(`public.advance_hosting_release_checked(
        ${expected.epoch},${quote(expected.release)},${quote(revision)},${quote(release)},false,${quote(nonce)})`),
      promote:async () => {
        expect(status()).toMatchObject({control:{paused:true,epoch:24,release:target},pilot:{state}});
        calls.push('promote');
      },
      verify:async () => true,
      resume:(...args) => { calls.push('resume'); return resume(...args); },
    };
    return {sql,status,receipt,ledger,plan,calls,api,resume,resumeQuery,session:() => server.session(database),
      save:next => { journal=next; },journal:() => journal};
  }

  it('journals both migrations and carries the exact scope through a release and lost acknowledgement', async () => {
    const f = fixture({rehearsal:true});
    const before = f.receipt();
    const held = f.ledger();
    expect(f.plan.blockers).toEqual([]);
    expect(JSON.stringify(f.plan)).not.toContain(reader);
    expect(JSON.stringify(f.plan)).not.toContain(before.envelope_id);
    const originalResume = f.api.resume;
    let resumeArgs;
    f.api.resume = (...args) => {
      resumeArgs = args;
      originalResume(...args);
      throw new Error('simulated lost acknowledgement after commit');
    };
    await expect(runRelease(f.plan,f.api,f.save)).rejects.toThrow('release_phase_uncertain');
    const pending = f.journal();
    expect(pending).toMatchObject({phase:'verified',pending:'resume'});
    expect(f.status()).toMatchObject({revision:pending.intents.resume,control:{paused:false,epoch:24,release:target},
      pilot:{state:'recurring',epoch:24,release:target,digest:f.plan.pilot.digest}});
    const completed = await runRelease(f.plan,f.api,f.save,pending);
    expect(completed.phase).toBe('complete');
    expect(f.calls).toEqual(['promote','resume']);
    expect(f.resume(...resumeArgs)).toEqual(f.status());
    expect(f.receipt()).toEqual({...before,epoch:24,release:target});
    expect(f.ledger()).toBe(held);
    f.sql("update recap_internal.hourly_youtube_pilot set proof_day=proof_day+1");
    await expect(runRelease(f.plan,f.api,f.save,completed)).rejects.toThrow('release_pilot_scope_changed');
    expect(() => f.resume(...resumeArgs)).toThrow('release_pilot_scope_changed');
  });

  it.each([
    ['source bindings',"update public.reader_collection_source_state set fingerprint='changed'"],
    ['envelope identity',"update recap_internal.hourly_youtube_pilot set envelope_id=gen_random_uuid()"],
    ['reader policy',"update public.reader_collection_policies set provider_enabled=false"],
    ['daily enrollment',"update public.daily_briefing_control set enabled=false"],
  ])('keeps processing paused when %s change between the read and resume', async (_label, mutation) => {
    const f = fixture();
    const originalResume = f.api.resume;
    f.api.resume = (...args) => {
      f.sql(mutation);
      expect(() => originalResume(...args)).toThrow('release_pilot_scope_changed');
      throw new Error('resume refused');
    };
    await expect(runRelease(f.plan,f.api,f.save)).rejects.toThrow('release_phase_uncertain');
    expect(f.status()).toMatchObject({control:{paused:true,epoch:24,release:target},pilot:{epoch:23,release:previous}});
  });

  it('holds every briefing gate row against concurrent writes through the resume commit', async () => {
    const f = fixture();
    const session = f.session();
    try {
      f.api.resume = async (...args) => {
        const result = JSON.parse((await session.command(`begin; set local role service_role; ${f.resumeQuery(...args)}`)).trim());
        expect(result).toMatchObject({control:{paused:false,epoch:24},pilot:{release:target,ready:true}});
        expect(f.status().control.paused).toBe(true);
        for (const mutation of [
          'update public.daily_briefing_control set enabled=false',
          'update public.daily_briefing_schedules set enabled=false',
          'delete from recap_internal.daily_briefing_pilot',
        ]) {
          expect(() => f.sql(`set lock_timeout='150ms'; ${mutation};`)).toThrow('55P03: canceling statement due to lock timeout');
        }
        await session.command('commit;');
        expect(f.status()).toEqual(result);
        return result;
      };
      expect((await runRelease(f.plan,f.api,f.save)).phase).toBe('complete');
      f.sql('update public.daily_briefing_control set enabled=false');
      expect(f.status().pilot.ready).toBe(false);
    } finally { session.close(); }
  });

  it('refuses resume at the monthly operating stop when the scope still matches', async () => {
    const f = fixture();
    const resume = f.api.resume;
    f.api.resume = (...args) => {
      f.sql(`create or replace function public.read_monthly_provider_budget() returns jsonb
        language sql stable security invoker as
        $$ select '{"limitUsd":20,"operatingLimitUsd":18,"paused":true}'::jsonb $$;`);
      expect(() => resume(...args)).toThrow('release_pilot_gates_changed');
      throw new Error('resume refused');
    };
    await expect(runRelease(f.plan,f.api,f.save)).rejects.toThrow('release_phase_uncertain');
    expect(f.status()).toMatchObject({control:{paused:true},pilot:{epoch:23,release:previous,ready:false}});
  });

  it('refuses resume when a provider job remains active outside the hosting ledger', async () => {
    const f = fixture();
    const resume = f.api.resume;
    f.api.resume = (...args) => {
      f.sql(`
        with source as (
          select * from public.reader_collection_source_state where source_id='fixture-source-0'
        ), check_row as (
          insert into public.reader_collection_checks(user_id,source_id,source_name,source_url,platform)
          select user_id,source_id,'Fixture','https://youtube.com','YouTube' from source returning id
        ), job as (
          insert into public.collection_jobs(user_id,source_id,source_name,source_url,platform,provider,status)
          select user_id,source_id,'Fixture','https://youtube.com','YouTube','apify','running' from source returning id
        )
        insert into public.reader_collection_provider_jobs(user_id,source_id,item_key,source_fingerprint,
          check_id,job_id,reservation_id,actor_id,maximum_usd)
        select source.user_id,source.source_id,'fixture-video',source.fingerprint,check_row.id,job.id,r.id,'fixture-actor',.02
        from source cross join check_row cross join job
        cross join public.reserve_collection_budget('fixture-active-job',.02,'job',null,'apify','fixture-actor') r;
      `);
      expect(() => resume(...args)).toThrow('release_pilot_provider_work_pending');
      throw new Error('resume refused');
    };
    await expect(runRelease(f.plan,f.api,f.save)).rejects.toThrow('release_phase_uncertain');
    expect(f.status()).toMatchObject({control:{paused:true},work:{queued:0,running:0},pilot:{epoch:23,busy:true}});
  });

  it.each([{state:'absent'},{state:'one-day'},{state:'recurring',paused:true}])(
    'preserves scope for $state and a predecessor paused by the operator',async mode => {
      const f = fixture(mode);
      const before = mode.state === 'absent' ? null : f.receipt();
      expect((await runRelease(f.plan,f.api,f.save)).phase).toBe('complete');
      expect(f.status()).toMatchObject({control:{paused:mode.paused??false,epoch:24,release:target},pilot:{state:mode.state}});
      if (before) expect(f.receipt()).toEqual(before);
      const expected = mode.paused ? ['promote'] : ['promote','resume'];
      expect(f.calls).toEqual(expected);
      expect(() => f.sql('set role authenticated;select public.read_hosting_release_pilot_status()')).toThrow('42501');
      expect(f.sql("select has_function_privilege('anon','public.resume_hosting_release_with_pilot_checked(bigint,text,uuid,uuid,jsonb)','execute')")).toBe('f');
    });
});

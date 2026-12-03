import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ReaderReleaseDb, jsonSql, readerSources } from './helpers/reader-release-db.mjs';

const pgBin = process.env.READER_TEST_PG_BIN || '/opt/homebrew/opt/postgresql@17/bin';
const migrations = new URL('../supabase/migrations/', import.meta.url);
const scalarFile = '20261203140050_scalar_analysis_status_updates.sql';
const migration = readFileSync(new URL(scalarFile, migrations), 'utf8');
const reader = 'analysis-storage-fixture';
const workspace = { version: 1, followedSourceIds: ['test-source'], customSources: [], importedUpdates: [],
  savedUpdateIds: [], readLaterIds: [], settings: {} };
const firstVideo = "where update_id = 'video-1'";
const reviewUpdate = "update public.admin_analysis_reviews set status = 'approved', resolved = '{\"label\":\"Fixture\"}', resolved_by = 'fixture-reviewer';";
const taskUpdate = "update public.automatic_content_tasks set state = 'blocked', error_code = 'analysis_budget_exhausted';";

describe.skipIf(!existsSync(join(pgBin, 'initdb')))('analysis status storage on disposable PostgreSQL 17', () => {
  let server, baseline;
  beforeAll(() => {
    server = new ReaderReleaseDb();
    baseline = server.fresh();
    for (const sql of readerSources()) server.sql(baseline, sql);
    for (const file of readdirSync(migrations).filter(file => file.endsWith('.sql') && file >= '20261111023125' && file < scalarFile).sort()) {
      server.sql(baseline, readFileSync(new URL(file, migrations), 'utf8'));
    }
  }, 45_000);
  afterAll(() => server?.close());

  function fixture(count = 50) {
    const database = server.fresh(baseline);
    const sql = query => server.sql(database, query);
    sql(`
      alter table public.admin_analysis_reviews set (autovacuum_enabled = false, toast.autovacuum_enabled = false);
      alter table public.automatic_content_tasks set (autovacuum_enabled = false, toast.autovacuum_enabled = false);
      insert into public.reader_workspaces(user_id, state) values ('${reader}', ${jsonSql(workspace)});
      insert into public.automatic_content_policies(user_id, enabled, starts_at) values ('${reader}', true, '2026-11-25');
      with body as (
        select string_agg(md5(n::text), '' order by n) as content from generate_series(1, 1200) n
      )
      insert into public.reader_source_updates(user_id, id, source_id, collection_id, published_at, record)
      select '${reader}', 'video-' || n, 'test-source', 'test-collection', '2026-12-01',
        jsonb_build_object('id', 'video-' || n, 'sourceId', 'test-source', 'publishedAt', '2026-12-01T00:00:00Z',
          'format', 'video', 'contentKind', 'transcript', 'isSample', false, 'content', body.content)
      from generate_series(1, ${count}) n cross join body;
      insert into public.admin_analysis_reviews(user_id, update_id, source_id, content_hash, kind, dedupe_key, source_snapshot, reason)
      select user_id, id, source_id, encode(sha256(convert_to(record->>'content', 'UTF8')), 'hex'), 'keyword', id, record, 'Synthetic storage fixture'
      from public.reader_source_updates;
      insert into public.automatic_content_tasks(user_id, update_id, source_id, content_hash, source_revision, source_fingerprint, source_snapshot, task)
      select user_id, id, source_id, encode(sha256(convert_to(record->>'content', 'UTF8')), 'hex'),
        public.content_analysis_source_revision(record), repeat('0', 64), record, 'keywords'
      from public.reader_source_updates;
    `);
    return sql;
  }

  function measure(sql, table, update, statusCheck) {
    const toast = `pg_relation_size((select reltoastrelid from pg_class where oid = 'public.${table}'::regclass))`;
    return JSON.parse(sql(`
      checkpoint;
      select pg_current_wal_insert_lsn() as wal_start, ${toast} as toast_start \\gset
      begin;
      set local role service_role;
      ${update}
      commit;
      select jsonb_build_object('rows', count(*), 'changed', count(*) filter (where ${statusCheck}),
        'toastHeapBefore', :'toast_start'::bigint, 'toastHeapAfter', ${toast},
        'walBytes', pg_wal_lsn_diff(pg_current_wal_insert_lsn(), :'wal_start'),
        'evidenceUnchanged', bool_and(t.source_snapshot = a.record))
      from public.${table} t join public.reader_source_updates a on (a.user_id, a.id) = (t.user_id, t.update_id);
    `));
  }

  it('classifies every column in the deployed schema as guarded or mutable', () => {
    const database = server.fresh(baseline);
    const sql = query => server.sql(database, query);
    sql(migration);
    const coverage = JSON.parse(sql(`
      with targets as (
        select t.table_name, t.relation, g.tgattr::smallint[] as guarded,
          (string_to_array(encode(g.tgargs,'escape'),chr(92)||'000'))[3:g.tgnargs] as mutable
        from (values
          ('admin_analysis_reviews','public.admin_analysis_reviews'::regclass,'admin_analysis_review_evidence_immutable'),
          ('automatic_content_tasks','public.automatic_content_tasks'::regclass,'automatic_content_task_evidence_immutable')
        ) t(table_name,relation,trigger_name)
        join pg_trigger g on g.tgrelid=t.relation and g.tgname=t.trigger_name
        where g.tgtype=19 and g.tgenabled in ('O','A') and not g.tgisinternal
          and g.tgfoid='recap_internal.guard_analysis_evidence_update()'::regprocedure
      ), columns as (
        select table_name,
          array_agg(a.attname::text order by a.attname collate "C") as all_columns,
          array_agg(a.attname::text order by a.attname collate "C") filter (where a.attnum=any(guarded)) as immutable_columns,
          mutable as mutable_columns
        from targets join pg_attribute a on a.attrelid=relation
        where a.attnum>0 and not a.attisdropped
        group by table_name, mutable
      )
      select jsonb_agg(to_jsonb(columns) order by table_name) from columns;
    `));
    expect(coverage.map(row => row.table_name)).toEqual(['admin_analysis_reviews', 'automatic_content_tasks']);
    for (const row of coverage) {
      const { table_name, all_columns, immutable_columns, mutable_columns } = row;
      // List equality detects both missing columns and duplicate classification.
      expect([...immutable_columns, ...mutable_columns].sort(), table_name).toEqual(all_columns);
    }
    console.info(JSON.stringify({analysisColumnCoverage:coverage}));
  });

  it('updates 50 preexisting rows on each table without rewriting their TOAST heap', () => {
    const before = fixture();
    const after = fixture();
    after(migration);
    const changes = [
      ['admin_analysis_reviews', reviewUpdate, "status = 'approved'"],
      ['automatic_content_tasks', taskUpdate, "state = 'blocked'"],
    ];
    for (const [table, update, state] of changes) {
      const previous = measure(before, table, update, state);
      const migrated = measure(after, table, update, state);
      console.info(JSON.stringify({ table, previous, migrated }));
      for (const result of [previous, migrated]) {
        expect(result).toMatchObject({ rows: 50, changed: 50, evidenceUnchanged: true });
        expect(result.toastHeapBefore).toBeGreaterThan(1_000_000);
      }
      expect(previous.toastHeapAfter - previous.toastHeapBefore).toBeGreaterThan(1_000_000);
      expect(migrated.toastHeapAfter).toBe(migrated.toastHeapBefore);
      expect(migrated.walBytes).toBeGreaterThan(0);
      expect(migrated.walBytes).toBeLessThan(previous.walBytes / 10);
    }
  });

  it('keeps insert validation, evidence immutability and the existing state guards', () => {
    const sql = fixture(1);
    sql(migration);
    const service = query => sql('set role service_role; ' + query);
    expect(() => service(`
      insert into public.admin_analysis_reviews(user_id, update_id, source_id, content_hash, kind, dedupe_key, source_snapshot, reason)
      select user_id, update_id, source_id, repeat('0', 64), kind, 'invalid-hash', source_snapshot, reason
      from public.admin_analysis_reviews;
    `)).toThrow(/PT400: Exact original source snapshot is required/);
    expect(() => service(`
      update public.admin_analysis_reviews set source_snapshot = source_snapshot || '{"changed":true}' ${firstVideo};
    `)).toThrow(/PT400: Original review evidence is immutable/);
    expect(() => service(`
      update public.admin_analysis_reviews set reason = 'Replaced evidence' ${firstVideo};
    `)).toThrow(/PT400: Original review evidence is immutable/);
    expect(() => service(`
      update public.automatic_content_tasks set source_snapshot = source_snapshot || '{"changed":true}' ${firstVideo};
    `)).toThrow(/PT409: Automatic source evidence and session are immutable/);
    expect(() => service(`
      update public.automatic_content_tasks set created_at = created_at - interval '1 day' ${firstVideo};
    `)).toThrow(/PT409: Automatic source evidence and session are immutable/);
    service(`
      update public.admin_analysis_reviews set source_snapshot = source_snapshot ${firstVideo};
      update public.automatic_content_tasks set source_snapshot = source_snapshot ${firstVideo};
    `);
    service(reviewUpdate);
    expect(() => service("update public.admin_analysis_reviews set status = 'rejected';")).toThrow(/PT409: Review already decided/);
    const sessionId = service(`
      insert into public.keyword_learning_sessions(user_id, state, sources, models, maximum_usd, max_calls, expires_at)
      values ('${reader}', 'released', '[{}]', array['deepseek/deepseek-v4.1-flash-1017'], .1, 1, now() + interval '1 hour')
      returning id;
    `);
    service(`update public.automatic_content_tasks
      set state = 'running', session_id = '${sessionId}', lease_token = gen_random_uuid(), lease_until = now() + interval '5 minutes';`);
    expect(() => service("update public.automatic_content_tasks set state = 'queued', session_id = null, lease_token = null, lease_until = null;"))
      .toThrow(/PT409: Automatic source evidence and session are immutable/);
  });

  it('retains the account-deletion fence for writes to both tables', () => {
    const sql = fixture(1);
    sql(migration);
    sql(`insert into recap_internal.account_deletions(user_id,identity_issuer,identity_subject,id)
      values ('${reader}','https://issuer.example.test','fixture-subject',gen_random_uuid());`);
    const service = query => sql('set role service_role; ' + query);
    expect(() => service(reviewUpdate)).toThrow(/PT403: Account deletion requested/);
    expect(() => service(taskUpdate)).toThrow(/PT403: Account deletion requested/);
    expect(() => service(`
      insert into public.admin_analysis_reviews(user_id,update_id,source_id,content_hash,kind,dedupe_key,source_snapshot,reason)
      select user_id,update_id,source_id,content_hash,kind,'deleted-account',source_snapshot,reason
      from public.admin_analysis_reviews;
    `)).toThrow(/PT403: Account deletion requested/);
    expect(() => service(`
      insert into public.automatic_content_tasks(user_id,update_id,source_id,content_hash,source_revision,source_fingerprint,source_snapshot,task)
      select user_id,update_id,source_id,content_hash,source_revision,source_fingerprint,source_snapshot,'recap'
      from public.automatic_content_tasks;
    `)).toThrow(/PT403: Account deletion requested/);
  });
});

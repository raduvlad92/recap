\set ON_ERROR_STOP on
-- Run with -v owner=... -v fixture=pm-test-<uuid> -v original=... and
-- one of: -v write=false -v create=false, -v write=true -v create=true,
-- -v write=true -v create=false. Supply private IDs outside Git.
\if :write
begin;
\else
begin read only;
\endif
set local statement_timeout = '10s';
set local lock_timeout = '2s';
select set_config('therecap.pm_test_owner', :'owner', true),
       set_config('therecap.pm_test_fixture', :'fixture', true),
       set_config('therecap.pm_test_original', :'original', true) \gset

-- The synthetic archive uses its own source ID. Deleting a row that retained
-- the original source ID would invalidate the original channel's hourly state.
do $$
declare
  owner_id text := current_setting('therecap.pm_test_owner');
  fixture_id text := current_setting('therecap.pm_test_fixture');
begin
  if fixture_id !~ '^pm-test-[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    or not exists(select 1 from public.reader_workspaces where user_id=owner_id)
    or exists(select 1 from public.reader_workspaces w, jsonb_array_elements(w.state->'customSources') s
       where w.user_id=owner_id and s->>'id'=fixture_id)
    or exists(select 1 from public.reader_collection_source_state where user_id=owner_id and source_id=fixture_id)
    or exists(select 1 from public.reader_collection_provider_jobs where user_id=owner_id and source_id=fixture_id)
    or exists(select 1 from public.reader_source_updates where user_id=owner_id and source_id=fixture_id and id<>fixture_id)
  then raise exception 'Fixture scope is missing or collides with real source state'; end if;
end $$;

\if :write
\if :create
do $$
declare
  owner_id text := current_setting('therecap.pm_test_owner');
  fixture_id text := current_setting('therecap.pm_test_fixture');
  original_id text := current_setting('therecap.pm_test_original');
  original public.reader_source_updates;
  cloned_record jsonb;
  original_hash text;
  keywords uuid[];
  recap_id uuid;
  keyword_task uuid;
  recap_task uuid;
begin
  if exists(select 1 from public.reader_source_updates where user_id=owner_id and id=fixture_id)
  then raise exception 'Fixture already exists'; end if;
  select * into strict original from public.reader_source_updates where (user_id,id)=(owner_id,original_id);
  if original.record->>'contentKind' is distinct from 'transcript'
     or original.published_at >= now()-interval '48 hours'
  then raise exception 'Use a retained November video with an exact transcript'; end if;
  original_hash := encode(sha256(convert_to(original.record->>'content','UTF8')), 'hex');

  select array_agg(k.id order by k.id) into keywords from (
    select r.id from public.admin_analysis_reviews r
    join public.admin_analysis_review_queue q on q.origin='analysis' and q.id=r.id
    where r.user_id=owner_id and r.update_id=original_id and r.content_hash=original_hash and r.kind='keyword'
      and q.status='pending' and r.created_at >= '2026-11-25T00:00:00Z' and r.created_at < '2026-11-26T00:00:00Z'
      and public.admin_video_review_score(r,original)=100
    order by r.id limit 2
  ) k;
  select r.id into recap_id from public.admin_analysis_reviews r
   where r.user_id=owner_id and r.update_id=original_id and r.content_hash=original_hash
     and r.kind='recap' and r.status='pending'
     and r.created_at >= '2026-11-25T00:00:00Z' and r.created_at < '2026-11-26T00:00:00Z'
     and case when jsonb_typeof(r.proposal->'highlights')='array'
       then jsonb_array_length(r.proposal->'highlights') between 1 and 6
        and not exists(select 1 from jsonb_array_elements(r.proposal->'highlights') p
          where coalesce(char_length(p->>'evidenceQuote'),0)<15
             or strpos(original.record->>'content',p->>'evidenceQuote')<1)
       else false end
   order by r.id limit 1;
  if cardinality(coalesce(keywords,'{}'))<>2 or recap_id is null
  then raise exception 'Need two exact-cited keywords and a retained cited recap from one video'; end if;

  cloned_record := (original.record - array['videoHighlights','videoSummary','videoKeywords','keywordApprovals',
    'keywordContentHash','keywordRuleVersion','processing']) || jsonb_build_object(
      'id',fixture_id,'sourceId',fixture_id,'title','PM-TEST · '||left(original.record->>'title',140),
      'topics','[]'::jsonb,'brands','[]'::jsonb,'collectedAt',original.collected_at);
  insert into public.reader_source_updates(user_id,id,source_id,collection_id,published_at,collected_at,record)
    values(owner_id,fixture_id,fixture_id,fixture_id,original.published_at,original.collected_at,cloned_record);
  insert into public.automatic_content_tasks(user_id,update_id,source_id,content_hash,source_revision,source_fingerprint,
      source_snapshot,task,state,review_count)
    values(owner_id,fixture_id,fixture_id,original_hash,public.content_analysis_source_revision(cloned_record),
      encode(sha256(convert_to(fixture_id,'UTF8')),'hex'),cloned_record,'keywords','review',2) returning id into keyword_task;
  insert into public.automatic_content_tasks(user_id,update_id,source_id,content_hash,source_revision,source_fingerprint,
      source_snapshot,task,state,review_count)
    values(owner_id,fixture_id,fixture_id,original_hash,public.content_analysis_source_revision(cloned_record),
      encode(sha256(convert_to(fixture_id,'UTF8')),'hex'),cloned_record,'recap','review',2) returning id into recap_task;
  insert into public.admin_analysis_reviews(user_id,update_id,source_id,content_hash,kind,dedupe_key,source_snapshot,proposal,reason,provenance)
    select owner_id,fixture_id,fixture_id,original_hash,'keyword',
      'automatic:'||keyword_task||':'||r.id,cloned_record,r.proposal,
      'The AI checker accepted this PM-TEST clone.',jsonb_build_object('origin','automatic_content','fixture',fixture_id)
    from public.admin_analysis_reviews r where r.id=any(keywords);
  insert into public.admin_analysis_reviews(user_id,update_id,source_id,content_hash,kind,dedupe_key,source_snapshot,proposal,reason,provenance)
    select owner_id,fixture_id,fixture_id,original_hash,'recap',
      'automatic:'||recap_task||':'||t.label,cloned_record,r.proposal,
      'PM-TEST recap for explicit '||t.label,jsonb_build_object('origin','automatic_content','fixture',fixture_id)
    from public.admin_analysis_reviews r cross join (values('approval'),('rejection')) t(label)
    where r.id=recap_id;
end $$;
\else
do $$
declare
  owner_id text := current_setting('therecap.pm_test_owner');
  fixture_id text := current_setting('therecap.pm_test_fixture');
  removed int;
begin
  perform 1 from public.reader_source_updates where (user_id,id,source_id)=(owner_id,fixture_id,fixture_id)
    and record->>'title' like 'PM-TEST · %' for update;
  if not found then raise exception 'Verified fixture archive not found'; end if;
  if (select count(*) from public.admin_analysis_reviews
       where (user_id,update_id,source_id)=(owner_id,fixture_id,fixture_id) and provenance->>'fixture'=fixture_id)<>4
     or exists(select 1 from public.admin_analysis_reviews
       where (user_id,update_id)=(owner_id,fixture_id) and provenance->>'fixture' is distinct from fixture_id)
     or exists(select 1 from public.daily_briefings where reader_id=owner_id and strpos(snapshot::text,fixture_id)>0)
  then raise exception 'Fixture descendants differ from the approved cleanup scope'; end if;
  delete from public.admin_audit_events e
   where (e.action in ('analysis_reviews.viewed','analysis.review.approved','analysis.review.rejected')
      and exists(select 1 from public.admin_analysis_reviews r where e.target_id=r.id::text
        and (r.user_id,r.update_id)=(owner_id,fixture_id) and r.provenance->>'fixture'=fixture_id))
      or (e.action in ('keyword.approved','keyword.rejected')
      and exists(select 1 from public.admin_keyword_reviews r where e.target_id=r.id::text
        and (r.user_id,r.update_id,r.source_id)=(owner_id,fixture_id,fixture_id)));
  delete from public.reader_source_updates where (user_id,id,source_id)=(owner_id,fixture_id,fixture_id);
  get diagnostics removed = row_count;
  if removed<>1 or exists(select 1 from public.admin_analysis_reviews where (user_id,update_id)=(owner_id,fixture_id))
     or exists(select 1 from public.admin_keyword_reviews where (user_id,update_id)=(owner_id,fixture_id))
     or exists(select 1 from public.automatic_content_tasks where (user_id,update_id)=(owner_id,fixture_id))
     or exists(select 1 from public.keyword_production_publications where (user_id,update_id)=(owner_id,fixture_id))
  then raise exception 'Fixture cleanup postconditions failed'; end if;
end $$;
\endif
\endif

-- Aggregate before/after evidence. Keep receipts and private keys outside Git.
select jsonb_build_object(
  'read_only',current_setting('transaction_read_only'),
  'library_saved',jsonb_array_length(coalesce(w.state->'savedUpdateIds','[]')),
  'library_read_later',jsonb_array_length(coalesce(w.state->'readLaterIds','[]')),
  'archive',(select count(*) from public.reader_source_updates a where a.user_id=w.user_id),
  'video_recaps',(select count(*) from public.reader_source_updates a where a.user_id=w.user_id and a.record->'videoSummary'->>'status'='ready'),
  'daily_recaps',(select count(*) from public.daily_briefings b where b.reader_id=w.user_id and b.deleted_at is null),
  'pending',(select count(*) from public.admin_analysis_review_queue q where q.status='pending'),
  'fixture_reviews',(select count(*) from public.admin_analysis_reviews r where r.user_id=w.user_id and r.update_id=:'fixture'))
from public.reader_workspaces w where w.user_id=:'owner';
\if :write
commit;
\else
rollback;
\endif

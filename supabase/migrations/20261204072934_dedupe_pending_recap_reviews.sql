begin;

-- Match the saved revision. Legacy reviews can prove it from their saved snapshot.
create function recap_internal.reusable_recap_review(p_reader text, p_update text, p_hash text, p_revision text)
returns uuid language sql stable strict security invoker set search_path = '' as $$
  select r.id
  from public.admin_analysis_reviews r
  cross join lateral (select case r.status when 'approved' then r.resolved else r.proposal end->'highlights') as draft(points)
  where (r.user_id, r.update_id, r.content_hash) = (p_reader, p_update, p_hash)
    and r.kind = 'recap' and r.status in ('pending', 'approved')
    and coalesce(r.provenance->>'sourceRevision', public.content_analysis_source_revision(r.source_snapshot)) = p_revision
    and case when jsonb_typeof(draft.points) = 'array' then
      jsonb_array_length(draft.points) > 0 and not exists (
        select 1 from jsonb_array_elements(draft.points) as point(value)
        where jsonb_typeof(point.value->'text') is distinct from 'string'
          or nullif(btrim(point.value->>'text'), '') is null
          or jsonb_typeof(point.value->'evidenceQuote') is distinct from 'string'
          or nullif(btrim(point.value->>'evidenceQuote'), '') is null
      )
      else false end
  order by (r.status = 'approved') desc, r.created_at, r.id
  limit 1
$$;
revoke all on function recap_internal.reusable_recap_review(text,text,text,text) from public, anon, authenticated, service_role;
grant execute on function recap_internal.reusable_recap_review(text,text,text,text) to service_role;

-- Owner SQL operators call this inside their admission and finalization
-- transactions. The archive lock also covers updates with no automatic task.
create function recap_internal.lock_reusable_recap_review(p_reader text, p_update text, p_hash text, p_revision text)
returns uuid language plpgsql strict security invoker set search_path = '' as $$
begin
  perform 1 from public.reader_workspaces where user_id = p_reader for key share;
  perform 1 from public.reader_source_updates
    where user_id = p_reader and id = p_update and public.content_analysis_source_revision(record) = p_revision
      and encode(sha256(convert_to(record->>'content','UTF8')),'hex') = p_hash
    for no key update;
  if not found then raise exception 'Recap retry source changed' using errcode = 'PT409'; end if;
  perform 1 from public.automatic_content_tasks
    where (user_id, update_id, content_hash, task) = (p_reader, p_update, p_hash, 'recap')
      and source_revision = p_revision for update;
  return recap_internal.reusable_recap_review(p_reader, p_update, p_hash, p_revision);
end
$$;
revoke all on function recap_internal.lock_reusable_recap_review(text,text,text,text) from public, anon, authenticated, service_role;
grant execute on function recap_internal.lock_reusable_recap_review(text,text,text,text) to service_role;

create or replace view public.admin_analysis_review_queue with (security_invoker = true) as
with decided_legacy_labels as materialized (
  select user_id, update_id, content_hash, normalized_label as label
  from public.admin_keyword_reviews
  where status <> 'pending'
  union all
  select user_id, update_id, content_hash, public.keyword_review_label_key(resolved_label)
  from public.admin_keyword_reviews
  where status = 'approved'
)
select r.id, 'analysis'::text as origin, r.kind, r.status, r.proposal, r.reason,
  r.updated_at, r.created_at,
  coalesce(snapshot.title, a.record->>'title', '') as source_title,
  coalesce(snapshot.url, a.record->>'url', '') as source_url
from public.admin_analysis_reviews r
join public.reader_source_updates a on (a.user_id, a.id) = (r.user_id, r.update_id)
left join public.admin_analysis_review_source_labels snapshot on snapshot.review_id = r.id
where not (r.status = 'pending' and r.kind = 'keyword' and exists (
  select 1 from decided_legacy_labels legacy
  where (legacy.user_id, legacy.update_id, legacy.content_hash, legacy.label) =
    (r.user_id, r.update_id, r.content_hash, public.keyword_review_label_key(r.proposal->>'label'))
))
and case when r.status = 'pending' and r.kind = 'recap' and r.dedupe_key like '%:failure'
  and r.proposal in ('{}'::jsonb, '{"highlights":[]}'::jsonb) then
    recap_internal.reusable_recap_review(r.user_id, r.update_id, r.content_hash,
      coalesce(r.provenance->>'sourceRevision', public.content_analysis_source_revision(r.source_snapshot))) is null
  else true end
union all
select q.id, 'legacy_keyword'::text, 'keyword'::text, q.status,
  jsonb_build_object('label', q.label, 'kind', q.kind), q.reason,
  q.updated_at, q.created_at, q.update_title, q.update_url
from public.admin_keyword_reviews q
where not exists (
  select 1 from public.admin_analysis_reviews r where r.legacy_keyword_review_id = q.id
) and not exists (
  select 1 from public.admin_analysis_reviews r
  where (r.user_id, r.update_id, r.content_hash) = (q.user_id, q.update_id, q.content_hash)
    and r.kind = 'keyword' and (q.status = 'pending' or r.status <> 'pending')
    and (public.keyword_review_label_key(r.proposal->>'label') = q.normalized_label
      or (q.status = 'approved' and public.keyword_review_label_key(r.proposal->>'label') =
        public.keyword_review_label_key(q.resolved_label)))
);

-- Keep the existing claim and finish checks. Check the draft under the existing
-- task lock, with the archive lock also serializing scoped owner operations.
do $migration$
declare
  claim text := pg_get_functiondef('recap_internal.claim_automatic_content_task(integer,text)'::regprocedure);
  finish text := pg_get_functiondef('public.finish_automatic_content_task(uuid,uuid,jsonb,text)'::regprocedure);
  change record;
  routine text;
begin
  for change in select * from (values
    ('claim', $old$ pilot_daily numeric; catch_up_total numeric;$old$,
     $new$ pilot_daily numeric; catch_up_total numeric; reused_review uuid;$new$),
    ('claim', $old$ select *into a from public.reader_source_updates where user_id=t.user_id and id=t.update_id for share;$old$,
     $new$ if t.task='recap' then
  select *into a from public.reader_source_updates where user_id=t.user_id and id=t.update_id for no key update;
 else
  select *into a from public.reader_source_updates where user_id=t.user_id and id=t.update_id for share;
 end if;$new$),
    ('claim', $old$ utc_day:=date_trunc$old$,
     $new$ if reason is null and t.task='recap' and not exists (
  select 1 from public.keyword_learning_requests request join public.reader_content_analysis_calls call on call.id=request.call_id
  where request.session_id=t.session_id and call.actual_usd is null
 ) then
  reused_review:=recap_internal.reusable_recap_review(t.user_id,t.update_id,t.content_hash,t.source_revision);
  if reused_review is not null then
   update public.automatic_content_tasks set state='review',review_count=0,error_code=null,lease_token=null,lease_until=null where id=t.id;
   update public.keyword_learning_sessions set state='closed' where id=t.session_id and state<>'closed';
   return jsonb_build_object('claimed',false,'reusedReviewId',reused_review);
  end if;
 end if;
 utc_day:=date_trunc$new$),
    ('finish', $old$ checker_score numeric; scored_checker boolean;$old$,
     $new$ checker_score numeric; scored_checker boolean; reused_review uuid;$new$),
    ('finish', $old$ if auto_publish then
  select*into a from public.reader_source_updates$old$,
     $new$ if auto_publish or t.task='recap' then
  select*into a from public.reader_source_updates$new$),
    ('finish', $old$ if reason is null and p_error_code in ('automatic_worker_yield'$old$,
     $new$ if reason is null and t.task='recap' and not unknown_call then
  reused_review:=recap_internal.reusable_recap_review(t.user_id,t.update_id,t.content_hash,t.source_revision);
  if reused_review is not null then
   update public.automatic_content_tasks set state='review',review_count=0,error_code=null,lease_token=null,lease_until=null where id=t.id;
   update public.keyword_learning_sessions set state='closed' where id=s.id;
   return jsonb_build_object('state','review','reviewCount',0,'reusedReviewId',reused_review);
  end if;
 end if;
 if reason is null and p_error_code in ('automatic_worker_yield'$new$)
  ) as patches(target, before_text, after_text) loop
    routine := case change.target when 'claim' then claim else finish end;
    if length(routine) - length(replace(routine, change.before_text, '')) <> length(change.before_text) then
      raise exception 'Unexpected automatic content % definition', change.target;
    end if;
    routine := replace(routine, change.before_text, change.after_text);
    if change.target = 'claim' then claim := routine; else finish := routine; end if;
  end loop;
  execute claim;
  execute finish;
end $migration$;

commit;

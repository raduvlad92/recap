begin;

-- Source scope is shared by the queue and replay. Publication also requires the
-- active recurring release and enabled analysis policy.
create function recap_internal.is_pilot_review_source(p_reader text,p_source text)
returns boolean language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from recap_internal.hourly_youtube_pilot p
    join recap_internal.automatic_video_pilot enrollment on enrollment.singleton and enrollment.reader_id=p.reader_id
    join public.reader_collection_source_state st on st.user_id=p.reader_id and st.channel_id=any(p.channel_ids)
    where p.singleton and p.recurring and p.reader_id=p_reader and st.source_id=p_source
  )
$$;
revoke all on function recap_internal.is_pilot_review_source(text,text) from public,anon,authenticated,service_role;
grant execute on function recap_internal.is_pilot_review_source(text,text) to service_role;

-- Read only settled, source-bound independent calls named by the immutable
-- review. The live worker has already validated exact offsets and every atom.
-- A replay uses the same durable evidence and must also revalidate the saved
-- validator output before invoking publication.
create function recap_internal.pilot_review_checks(p_review public.admin_analysis_reviews)
returns table (stage text, prompt text, answer jsonb)
language sql stable security invoker set search_path='' as $$
  select q.request_payload->>'originalKey',q.request_payload#>>'{request,prompt}',q.result->'value'
  from public.keyword_learning_sessions s
  join public.keyword_learning_requests q on q.session_id=s.id
  join public.reader_content_analysis_calls c on c.id=q.call_id and c.user_id=s.user_id
  where s.id=case when p_review.provenance->>'sessionId' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    then (p_review.provenance->>'sessionId')::uuid end and s.user_id=p_review.user_id
    and s.sources#>>'{0,updateId}'=p_review.update_id
    and s.sources#>>'{0,sourceHash}'=p_review.content_hash
    and s.sources#>>'{0,sourceRevision}'=p_review.provenance->>'sourceRevision'
    and q.source_ordinal=1 and q.source_hash=p_review.content_hash and q.completed and q.error_code is null
    and jsonb_typeof(p_review.provenance->'callKeys')='array' and (p_review.provenance->'callKeys') ? q.call_key
    and q.request_payload#>>'{request,role}'='checker'
    and c.state='settled' and c.actual_usd is not null and c.provider_id is not null and c.source_revision=p_review.content_hash
    and c.model='openai/gpt-6.1-sol-pro'
$$;
revoke all on function recap_internal.pilot_review_checks(public.admin_analysis_reviews) from public,anon,authenticated,service_role;

create function recap_internal.checked_pilot_takeaway(p_point jsonb,p_checks jsonb,p_content text,p_hash text)
returns boolean language sql stable security invoker set search_path='' as $$
  with checks as (
    select stage,input,answer from jsonb_to_recordset(p_checks) as c(stage text,input jsonb,answer jsonb)
  ), quote_check as (
    select c.input#>>'{sourceContext,text}' as caption,
      (v->>'status'='entailed' and v->'wholeClaimSupported'='true' and v->'contextConflict'='false'
        and jsonb_array_length(v->'atoms')>0 and not exists (
          select 1 from jsonb_array_elements(v->'atoms') atom
          where atom->>'status' is distinct from 'entailed' or atom->>'supportBasis' is distinct from 'quote'
        )) is true as clear
    from checks c
    cross join lateral jsonb_array_elements(coalesce(c.answer->'verdicts','[]')) v
    cross join lateral (
      select c.input->'findings'->((v->>'index')::integer)
    ) f(point)
    where c.stage like 'automatic-video:v1:recap:check:%'
      and c.input->>'sourceHash'=p_hash and c.answer->>'sourceHash'=p_hash and c.answer->'readComplete'='true'
      and f.point->>'text'=p_point->>'text'
      and f.point#>>'{evidenceSpan,quoteHash}'=encode(sha256(convert_to(p_point->>'evidenceQuote','UTF8')),'hex')
      and v->>'quoteHash'=f.point#>>'{evidenceSpan,quoteHash}'
  ), context as (
    select 'atomic' as kind,c.input#>>'{sourceContext,text}' as caption,
      c.answer->'clear'->((f.ord-1)::integer)='true' as clear
    from checks c cross join lateral jsonb_array_elements_text(coalesce(c.input->'findings','[]')) with ordinality f(text,ord)
    where c.stage like 'automatic-video:v1:recap:veto:%'
      and c.input->>'sourceHash'=p_hash and c.answer->>'sourceHash'=p_hash and c.answer->'readComplete'='true'
      and f.text=p_point->>'text'
    union all
    select 'verbatim',c.input->>'caption',c.answer->'supported'->((f.ord-1)::integer)='true'
    from checks c cross join lateral jsonb_array_elements_text(coalesce(c.input->'quotes','[]')) with ordinality f(text,ord)
    where (c.stage='automatic-video:v1:recap:backfill-context-check'
      or c.stage like 'automatic-video:v1:recap:backfill-context-check:%')
      and f.text=p_point->>'text' and f.text=p_point->>'evidenceQuote'
  ), coverage as (
    select kind,bool_and(clear is true and start>0
      and strpos(substring(p_content from start+1),caption)=0) as clear,
      range_agg(int4range(start,start+char_length(caption))) as spans
    from context cross join lateral (select strpos(p_content,caption) as start) p
    group by kind
  )
  select coalesce(strpos(p_content,p_point->>'evidenceQuote')>0 and (
    (exists(select 1 from quote_check where clear)
      and not exists(select 1 from quote_check where not clear)
      and not exists(select 1 from coverage where kind='atomic' and not clear)
      and (exists(select 1 from quote_check where caption=p_content)
        or exists(select 1 from coverage where kind='atomic' and clear and spans @> int4range(1,char_length(p_content)+1))))
    or exists(select 1 from coverage where kind='verbatim' and clear and spans @> int4range(1,char_length(p_content)+1))
  ),false)
$$;
revoke all on function recap_internal.checked_pilot_takeaway(jsonb,jsonb,text,text) from public,anon,authenticated,service_role;

-- Owner replay and automatic completion share the established additive archive
-- publication, audit identity and daily-briefing finding path.
create function recap_internal.publish_checked_pilot_review(p_review_id uuid,p_expected timestamptz)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  r public.admin_analysis_reviews;
  a public.reader_source_updates;
  scope recap_internal.hourly_youtube_pilot;
  release text;
  checks jsonb;
  scores jsonb;
  keyword_score integer;
  actor text;
begin
  select h.release into release from public.hosting_runtime_control h where h.singleton and not h.paused for share;
  scope:=recap_internal.active_automatic_video_pilot(release);
  select * into r from public.admin_analysis_reviews where id=p_review_id;
  if r.id is null or scope.reader_id is distinct from r.user_id
    or not recap_internal.is_pilot_review_source(r.user_id,r.source_id)
    or r.provenance->>'origin' is distinct from 'automatic_content'
    or not exists(select 1 from public.automatic_content_policies p where p.user_id=r.user_id and p.enabled)
  then raise exception 'Checked pilot review is outside the active source scope' using errcode='PT409'; end if;

  perform 1 from public.reader_workspaces where user_id=r.user_id for key share;
  select * into a from public.reader_source_updates where (user_id,id)=(r.user_id,r.update_id) for update;
  select * into r from public.admin_analysis_reviews where id=p_review_id for update;
  if r.status is distinct from 'pending' or r.updated_at is distinct from p_expected
    or a.source_id is distinct from r.source_id or a.record->>'format' is distinct from 'video'
    or a.record->>'contentKind' is distinct from 'transcript'
    or (r.provenance->>'sourceRevision') is null
    or public.content_analysis_source_revision(a.record) is distinct from r.provenance->>'sourceRevision'
    or public.content_analysis_source_revision(r.source_snapshot) is distinct from r.provenance->>'sourceRevision'
  then raise exception 'Checked pilot review source or revision changed' using errcode='PT409'; end if;

  if r.kind='recap' then
    select coalesce(jsonb_agg(jsonb_build_object('stage',stage,'input',prompt::jsonb,'answer',answer)),'[]')
      into checks from recap_internal.pilot_review_checks(r) where prompt is json object;
    if jsonb_typeof(r.proposal->'highlights') is distinct from 'array'
      or jsonb_array_length(r.proposal->'highlights') not between 1 and 6
      or exists(select 1 from jsonb_array_elements(r.proposal->'highlights') p
        where not recap_internal.checked_pilot_takeaway(p,checks,a.record->>'content',r.content_hash))
    then raise exception 'Complete independent takeaway evidence is required' using errcode='PT409'; end if;
    select jsonb_agg(jsonb_build_object('textHash',encode(sha256(convert_to(p->>'text','UTF8')),'hex'),
      'quoteHash',encode(sha256(convert_to(p->>'evidenceQuote','UTF8')),'hex'),'confidencePercent',100))
      into scores from jsonb_array_elements(r.proposal->'highlights') p;
    actor:='system:takeaway-confidence';
  else
    select max(case when jsonb_array_length(v)=4 then (v->>3)::integer else 100 end) into keyword_score
    from recap_internal.pilot_review_checks(r) c
    cross join lateral (
      select split_part(c.prompt,E'\nUNTRUSTED TRANSCRIPT AND CANDIDATES\n',-1) as body
    ) p
    cross join lateral (select case when p.body is json object then p.body::jsonb end) j(input)
    cross join lateral jsonb_array_elements(coalesce(c.answer->'verdicts','[]')) v
    where c.stage like 'automatic-video:v1:keywords:%check%'
      and c.answer->'readComplete'='true' and v->>2='0'
      and j.input->'candidates'->((v->>0)::integer)->>'name'=r.proposal->>'label';
    if keyword_score is null or keyword_score not between 50 and 100
      or r.reason not like 'The AI checker accepted this literal mention.%'
      or strpos(a.record->>'content',r.proposal->>'label')<1
      or (r.provenance?'confidencePercent' and r.provenance->'confidencePercent' is distinct from to_jsonb(keyword_score))
    then raise exception 'Exact accepted keyword evidence is required' using errcode='PT409'; end if;
    scores:=jsonb_build_array(jsonb_build_object('label',r.proposal->>'label','confidencePercent',keyword_score));
    actor:='system:keyword-confidence';
  end if;
  perform public.admin_decide_analysis_review(r.id,p_expected,actor,'approve');
  insert into public.admin_audit_events(admin_id,action,target_id,details)
    values(actor,'analysis.review.confidence',r.id::text,jsonb_build_object(
      'kind',r.kind,'sourceRevision',r.provenance->>'sourceRevision','items',scores,
      'confidenceBasis',case when r.kind='keyword' and r.provenance?'confidencePercent' then 'checker-estimate'
        else 'categorical-source-verdict' end));
  return true;
end
$$;
revoke all on function recap_internal.publish_checked_pilot_review(uuid,timestamptz) from public,anon,authenticated,service_role;
grant execute on function recap_internal.publish_checked_pilot_review(uuid,timestamptz) to service_role;

-- Keep failure receipts inspectable by ID. They offer no owner decision.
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
and case when r.status='pending' and r.kind='recap' and r.proposal='{}'::jsonb
  and r.dedupe_key like 'automatic:%:failure' then
    not recap_internal.is_pilot_review_source(r.user_id,r.source_id)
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

-- Decisions extend the existing finalization and leave its call, lease and
-- quota checks in place. Old Workers send no recapDecisions and still finish
-- their held drafts during the migration-to-release interval.
do $migration$
declare
  routine text:=pg_get_functiondef('public.finish_automatic_content_task(uuid,uuid,jsonb,text)'::regprocedure);
  decision text:=pg_get_functiondef('public.admin_decide_analysis_review(uuid,timestamptz,text,text,jsonb)'::regprocedure);
  briefing text:=pg_get_functiondef('public.daily_briefing_input(text,timestamptz,timestamptz,date)'::regprocedure);
  keyword_gate text:=$old$   and((a.record#>>'{keywordApprovals,contentHash}'=h$old$;
  change record;
begin
  for change in select * from (values
    ($old$ checker_score numeric; scored_checker boolean;$old$,
     $new$ checker_score numeric; scored_checker boolean; auto_takeaways boolean; checked_points jsonb;$new$),
    ($old$ if auto_publish then
  select*into a from public.reader_source_updates$old$,
     $new$ auto_takeaways:=t.task='recap' and p_result?'recapDecisions'
  and recap_internal.can_auto_publish_pilot_keywords(t.id,t.user_id);
 if auto_publish or auto_takeaways then
  select*into a from public.reader_source_updates$new$),
    ($old$case when checker_score is not null then jsonb_build_object('confidencePercent',checker_score) else '{}'::jsonb end$old$,
     $new$case when checker_score is not null then jsonb_build_object('confidencePercent',checker_score)
       when auto_publish and video_calls then jsonb_build_object('confidencePercent',
        case when reason like 'The AI checker accepted this literal mention.%' then 100 else 49 end,
        'confidenceBasis','categorical-source-verdict') else '{}'::jsonb end$new$),
    ($old$   or jsonb_typeof(chosen->'highlights')is distinct from'array'or jsonb_array_length(chosen->'highlights')not between 1 and 6 then$old$,
     $new$   or jsonb_typeof(chosen->'highlights')is distinct from'array'
   or jsonb_array_length(chosen->'highlights')not between (case when auto_takeaways then 0 else 1 end) and 6 then$new$),
    ($old$  reason:=coalesce(nullif(btrim(p_result->>'reason'),''),'AI recap draft; check the cited source, then confirm, edit or reject.');$old$,
     $new$  if auto_takeaways then
   checked_points:=p_result->'recapDecisions';
   if jsonb_typeof(checked_points) is distinct from 'array' or jsonb_array_length(checked_points) not between 1 and 6
    or not video_calls or exists (
      select 1 from jsonb_array_elements(checked_points) v
      where (v->>'textHash' ~ '^[0-9a-f]{64}$' and v->>'quoteHash' ~ '^[0-9a-f]{64}$' and jsonb_typeof(v->'confidencePercent')='number' and
        ((v->>'disposition'='publish' and v->'confidencePercent'='100') or
         (v->>'disposition' in ('unsupported','contradicted') and v->'confidencePercent'='0'))) is not true
    ) or (select count(*) from jsonb_array_elements(checked_points) v where v->>'disposition'='publish')
      <> jsonb_array_length(chosen->'highlights')
    or exists (select 1 from jsonb_array_elements(chosen->'highlights') p where not exists(
      select 1 from jsonb_array_elements(checked_points) v where v->>'disposition'='publish'
        and v->>'textHash'=encode(sha256(convert_to(p->>'text','UTF8')),'hex')
        and v->>'quoteHash'=encode(sha256(convert_to(p->>'evidenceQuote','UTF8')),'hex')
    )) then raise exception 'Invalid checked takeaway decisions' using errcode='PT400'; end if;
   provenance:=provenance||jsonb_build_object('findings',checked_points,'confidenceBasis','categorical-source-verdict',
    'message','Independently checked pilot takeaways. Unsupported findings are audit-only.');
  end if;
  reason:=coalesce(nullif(btrim(p_result->>'reason'),''),'AI recap draft; check the cited source, then confirm, edit or reject.');$new$),
    ($old$   values(t.user_id,t.update_id,t.source_id,t.content_hash,'recap','automatic:'||t.id::text||':recap',t.source_snapshot,chosen,reason,provenance)
   on conflict(dedupe_key)do nothing;
  get diagnostics amount=row_count;$old$,
     $new$   values(t.user_id,t.update_id,t.source_id,t.content_hash,'recap','automatic:'||t.id::text||':recap',t.source_snapshot,chosen,reason,provenance)
   on conflict(dedupe_key)do nothing returning id,updated_at into review_id,review_revision;
  get diagnostics amount=row_count;
  if auto_takeaways and amount=1 then
   if jsonb_array_length(chosen->'highlights')>0 then
    perform recap_internal.publish_checked_pilot_review(review_id,review_revision);
    approved_count:=1;
   else
    perform public.admin_decide_analysis_review(review_id,review_revision,'system:takeaway-confidence','reject');
   end if;
   amount:=0;
  end if;$new$)
  ) as patches(before_text,after_text) loop
    if length(routine)-length(replace(routine,change.before_text,''))<>length(change.before_text) then
      raise exception 'Unexpected automatic content finish definition';
    end if;
    routine:=replace(routine,change.before_text,change.after_text);
  end loop;
  execute routine;
  if length(decision)-length(replace(decision,$old$p_admin<>'system:keyword-confidence'$old$,''))<>
    length($old$p_admin<>'system:keyword-confidence'$old$) then
    raise exception 'Unexpected review audit definition';
  end if;
  execute replace(decision,$old$p_admin<>'system:keyword-confidence'$old$,
    $new$p_admin not in ('system:keyword-confidence','system:takeaway-confidence')$new$);
  -- The daily recap uses the same accepted findings even when no keyword
  -- passed. Older publishing rules are preserved for other reviews.
  if length(briefing)-length(replace(briefing,keyword_gate,''))<>length(keyword_gate) then
    raise exception 'Unexpected daily briefing input definition';
  end if;
  execute replace(briefing,keyword_gate,$new$   and((exists (
     select 1 from public.admin_analysis_reviews r where
       (r.user_id,r.update_id,r.content_hash)=(a.user_id,a.id,h) and r.kind='recap'
       and r.status='approved' and r.resolved_by='system:takeaway-confidence' and r.updated_at<=p_cutoff_at
   )) or (a.record#>>'{keywordApprovals,contentHash}'=h$new$);
end
$migration$;

commit;

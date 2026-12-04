begin;

create function recap_internal.can_auto_publish_pilot_keywords(p_task_id uuid, p_reader_id text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists(
    select 1 from recap_internal.automatic_video_pilot_tasks m
    join public.hosting_runtime_control h on h.singleton and not h.paused
    cross join lateral recap_internal.active_automatic_video_pilot(h.release) p
    where m.task_id=p_task_id and p.reader_id=p_reader_id
  )
$$;
revoke all on function recap_internal.can_auto_publish_pilot_keywords(uuid,text) from public, anon, authenticated, service_role;
grant execute on function recap_internal.can_auto_publish_pilot_keywords(uuid,text) to service_role;

-- Preserve the existing finish validation and publication path. The current
-- pilot can finish legacy checker sessions and new numerically scored ones.
do $migration$
declare
  routine text := pg_get_functiondef('public.finish_automatic_content_task(uuid,uuid,jsonb,text)'::regprocedure);
  decision text := pg_get_functiondef('public.admin_decide_analysis_review(uuid,timestamptz,text,text,jsonb)'::regprocedure);
  change record;
begin
  for change in select * from (values
    ($old$amount integer:=0;inserted integer;unknown_call boolean;key_count integer;video_calls boolean;$old$,
     $new$amount integer:=0;inserted integer;unknown_call boolean;key_count integer;video_calls boolean;
 auto_publish boolean; approved_count integer:=0; review_id uuid; review_revision timestamptz;
 checker_score numeric; scored_checker boolean;$new$),
    ($old$ select*into a from public.reader_source_updates where user_id=t.user_id and id=t.update_id for share;$old$,
     $new$ auto_publish:=t.task='keywords' and recap_internal.can_auto_publish_pilot_keywords(t.id,t.user_id);
 if auto_publish then
  select*into a from public.reader_source_updates where user_id=t.user_id and id=t.update_id for no key update;
 else
  select*into a from public.reader_source_updates where user_id=t.user_id and id=t.update_id for share;
 end if;$new$),
    ($old$ if t.task='keywords'then
  if p_result->>'kind'is distinct from'keywords'$old$,
     $new$ if t.task='keywords'then
  select exists(
   select 1 from public.keyword_learning_requests request where request.session_id=s.id and request.completed
    and request.request_payload->>'originalKey'='automatic-video:v1:keywords:scored-v1:check'
    and request.request_payload#>>'{request,role}'='checker'
  ) into scored_checker;
  if p_result->>'kind'is distinct from'keywords'$new$),
    ($old$(entry-array['label','kind','reason'])<>'{}'::jsonb$old$,
     $new$(entry-array['label','kind','reason','confidencePercent'])<>'{}'::jsonb$new$),
    ($old$   if char_length(reason)>2000 then raise exception 'Automatic reason is too long'using errcode='PT400';end if;
   insert into public.admin_analysis_reviews(user_id,update_id,source_id,content_hash,kind,dedupe_key,source_snapshot,proposal,reason,provenance)
    values(t.user_id,t.update_id,t.source_id,t.content_hash,'keyword','automatic:'||t.id::text||':keyword:'||encode(sha256(convert_to(public.keyword_review_label_key(label),'UTF8')),'hex'),
     t.source_snapshot,jsonb_build_object('label',label,'kind',kind),reason,provenance)
    on conflict(dedupe_key)do nothing;
   get diagnostics inserted=row_count;amount:=amount+inserted;$old$,
     $new$   if char_length(reason)>2000 then raise exception 'Automatic reason is too long'using errcode='PT400';end if;
   checker_score:=null;
   if entry?'confidencePercent' or scored_checker then
    if not scored_checker or jsonb_typeof(entry->'confidencePercent') is distinct from 'number' then
     raise exception 'Scored keywords need a scored checker and numeric confidence' using errcode='PT400';
    end if;
    checker_score:=(entry->>'confidencePercent')::numeric;
    if checker_score not between 0 and 100 or checker_score<>trunc(checker_score)
      or (checker_score>=50) is distinct from (reason like 'The AI checker accepted this literal mention.%') then
     raise exception 'Invalid keyword confidence' using errcode='PT400';
    end if;
   end if;
   insert into public.admin_analysis_reviews(user_id,update_id,source_id,content_hash,kind,dedupe_key,source_snapshot,proposal,reason,provenance)
    values(t.user_id,t.update_id,t.source_id,t.content_hash,'keyword','automatic:'||t.id::text||':keyword:'||encode(sha256(convert_to(public.keyword_review_label_key(label),'UTF8')),'hex'),
     t.source_snapshot,jsonb_build_object('label',label,'kind',kind),reason,provenance||
      case when checker_score is not null then jsonb_build_object('confidencePercent',checker_score) else '{}'::jsonb end)
    on conflict(dedupe_key)do nothing returning id,updated_at into review_id,review_revision;
   get diagnostics inserted=row_count;amount:=amount+inserted;
   if inserted=1 and auto_publish and video_calls and reason like 'The AI checker accepted this literal mention.%'
    and (case when scored_checker then checker_score>=50 else checker_score is null end)
    and not exists(
      select 1 from public.admin_keyword_reviews decision
      where (decision.user_id,decision.update_id,decision.content_hash)=(t.user_id,t.update_id,t.content_hash)
       and decision.status<>'pending' and (decision.normalized_label=public.keyword_review_label_key(btrim(entry->>'label'))
        or (decision.status='approved' and public.keyword_review_label_key(decision.resolved_label)=public.keyword_review_label_key(btrim(entry->>'label'))))
    ) then
    perform public.admin_decide_analysis_review(review_id,review_revision,'system:keyword-confidence','approve');
    amount:=amount-1;approved_count:=approved_count+1;
   end if;$new$),
    ($old$return jsonb_build_object('state','review','reviewCount',amount);$old$,
     $new$return jsonb_build_object('state','review','reviewCount',amount)||
  case when approved_count>0 then jsonb_build_object('autoApprovedCount',approved_count) else '{}'::jsonb end;$new$)
  ) as patches(before_text,after_text) loop
    if length(routine)-length(replace(routine,change.before_text,''))<>length(change.before_text) then
      raise exception 'Unexpected automatic content finish definition';
    end if;
    routine:=replace(routine,change.before_text,change.after_text);
  end loop;
  execute routine;
  if length(decision)-length(replace(decision,$old$'manualSourceReview',true,'published'$old$,''))<>
    length($old$'manualSourceReview',true,'published'$old$) then
    raise exception 'Unexpected review audit definition';
  end if;
  execute replace(decision,$old$'manualSourceReview',true,'published'$old$,
    $new$'manualSourceReview',p_admin<>'system:keyword-confidence','published'$new$);
end $migration$;

commit;

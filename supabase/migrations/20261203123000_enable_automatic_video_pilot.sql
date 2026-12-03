begin;

create table recap_internal.automatic_video_pilot (
  singleton boolean primary key default true check (singleton),
  reader_id text not null references public.reader_workspaces(user_id) on delete cascade,
  activated_at timestamptz not null default clock_timestamp()
);

create table recap_internal.automatic_video_pilot_tasks (
  task_id uuid primary key references public.automatic_content_tasks(id) on delete cascade,
  catch_up boolean not null
);

create table recap_internal.automatic_video_pilot_calls (
  call_id uuid primary key references public.reader_content_analysis_calls(id) on delete cascade,
  catch_up boolean not null
);

alter table recap_internal.automatic_video_pilot enable row level security;
alter table recap_internal.automatic_video_pilot_tasks enable row level security;
alter table recap_internal.automatic_video_pilot_calls enable row level security;
revoke all on recap_internal.automatic_video_pilot, recap_internal.automatic_video_pilot_tasks, recap_internal.automatic_video_pilot_calls
  from public, anon, authenticated, service_role;

-- Only the reviewed recurring YouTube scope can enable this lane. Keep the
-- first activation across releases so reattachment never restarts catch-up.
create function recap_internal.active_automatic_video_pilot(p_release text)
returns recap_internal.hourly_youtube_pilot
language sql stable set search_path = '' as $$
  select p.*
  from recap_internal.hourly_youtube_pilot p
  join public.hosting_runtime_control h on h.singleton and (h.epoch,h.release) = (p.epoch,p.release)
  where p.singleton and p.recurring and h.owner = 'cloudflare' and h.old_host_fenced
    and not h.paused and h.release = p_release
    and p.channel_ids = array['UCdBK94H6oZT2Q7l0-b0xmMg','UCeeFfhMcJa1kjtfZAGskOCA','UChIs72whgZI9w6d6FhwGGHA']
$$;

create function recap_internal.automatic_video_pilot_spend(p_day timestamptz)
returns table (daily_usd numeric, catch_up_usd numeric)
language sql stable set search_path = '' as $$
  select coalesce(sum(x.usd) filter (where c.created_at >= p_day or c.actual_usd is null), 0),
    coalesce(sum(x.usd) filter (where p.catch_up), 0)
  from recap_internal.automatic_video_pilot_calls p
  join public.reader_content_analysis_calls c on c.id = p.call_id
  cross join lateral (select greatest(coalesce(c.actual_usd,c.maximum_usd),coalesce(c.observed_usd,0)) usd) x
$$;

create function public.sync_automatic_video_pilot(p_release text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  scope recap_internal.hourly_youtube_pilot;
  start_at timestamptz;
  caught_up boolean;
  added integer;
begin
  scope := recap_internal.active_automatic_video_pilot(p_release);
  if scope.reader_id is null or pg_database_size(current_database()) > 420000000 then
    return jsonb_build_object('synchronized',0);
  end if;
  insert into recap_internal.automatic_video_pilot(reader_id) values (scope.reader_id)
    on conflict (singleton) do nothing;
  select p.activated_at into start_at from recap_internal.automatic_video_pilot p
    where p.singleton and p.reader_id = scope.reader_id for update;
  if start_at is null then return jsonb_build_object('synchronized',0); end if;
  select catch_up_usd + .10 > 1.50 into caught_up from recap_internal.automatic_video_pilot_spend(current_timestamp);

  update public.automatic_content_tasks t set state = 'queued', error_code = null
  from recap_internal.automatic_video_pilot_tasks m, public.automatic_content_policies p
  where m.task_id = t.id and t.user_id = scope.reader_id and p.user_id = t.user_id and p.enabled
    and t.state = 'blocked' and t.error_code = 'analysis_daily_budget_exhausted'
    and t.updated_at < date_trunc('day', current_timestamp, 'UTC')
    and (not m.catch_up or not caught_up)
    and (t.session_id is null or exists(select 1 from public.keyword_learning_sessions s
      where s.id = t.session_id and s.state = 'released' and s.expires_at > current_timestamp));

  -- Existing review, failure, and proof receipts remain immutable. A video
  -- with only one existing task can still receive its missing counterpart.
  with eligible as materialized (
    select a.user_id,a.id,a.source_id,a.record,a.collected_at,k.task,h.hash, t.id as queued_id
    from public.automatic_content_policies p
    join public.reader_workspaces w using (user_id)
    join public.reader_collection_source_state s using (user_id)
    join public.reader_source_updates a on (a.user_id,a.source_id) = (s.user_id,s.source_id)
    cross join (values('keywords'::text),('recap'::text)) k(task)
    cross join lateral (select encode(sha256(convert_to(a.record->>'content','UTF8')),'hex') hash) h
    left join public.automatic_content_tasks t
      on (t.user_id,t.update_id,t.content_hash,t.task) = (a.user_id,a.id,h.hash,k.task)
    where p.user_id = scope.reader_id and p.enabled and s.channel_id = any(scope.channel_ids)
      and a.collected_at >= greatest(p.starts_at, '2026-12-01 00:00:00+00'::timestamptz)
      and (not caught_up or a.collected_at >= start_at)
      and a.record->>'format' = 'video' and a.record->>'contentKind' = 'transcript'
      and public.content_analysis_eligible(w.state,a.record)
      and not (case when k.task = 'keywords' then (public.content_analysis_keyword_provenance(a.record)#>>'{}') = h.hash
        else a.record#>>'{videoSummary,captionHash}' = h.hash and a.record#>>'{videoSummary,status}' = 'ready' end is true)
      and (t.id is null or (t.state = 'queued' and t.session_id is null
        and not exists(select 1 from recap_internal.automatic_video_pilot_tasks m where m.task_id = t.id)))
      and not exists(select 1 from public.reader_content_analysis_calls c
        where c.user_id = a.user_id and c.actual_usd is null
        and c.source_revision in (h.hash,public.content_analysis_source_revision(a.record)))
    order by a.collected_at,a.id,k.task desc
    limit 20
  ), inserted as (
    insert into public.automatic_content_tasks(
      user_id,update_id,source_id,content_hash,source_revision,source_fingerprint,source_snapshot,task
    )
    select e.user_id,e.id,e.source_id,e.hash,public.content_analysis_source_revision(e.record),
      public.content_analysis_source_fingerprint(w.state,e.source_id),e.record,e.task
    from eligible e join public.reader_workspaces w using(user_id)
    where e.queued_id is null
    order by e.collected_at,e.id,e.task desc
    on conflict (user_id,update_id,content_hash,task) do nothing
    returning id,user_id,update_id,task
  )
  insert into recap_internal.automatic_video_pilot_tasks(task_id,catch_up)
  select coalesce(e.queued_id,i.id),e.collected_at < start_at
  from eligible e left join inserted i on (i.user_id,i.update_id,i.task) = (e.user_id,e.id,e.task)
  where coalesce(e.queued_id,i.id) is not null
  on conflict (task_id) do nothing;
  get diagnostics added = row_count;
  return jsonb_build_object('synchronized',added);
end;
$$;

-- Share the existing lock order, finite sessions, and lease checks.
create function recap_internal.claim_automatic_content_task(p_lease_seconds integer,p_pilot_release text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare t public.automatic_content_tasks;p public.automatic_content_policies;
 a public.reader_source_updates;w public.reader_workspaces;b public.content_analysis_budget;
 op public.reader_content_analysis_policies;s public.keyword_learning_sessions;
 utc_day timestamptz;global_day numeric;owner_day numeric;reason text; resumed_at timestamptz;
 scope recap_internal.hourly_youtube_pilot;
 pilot_daily numeric; catch_up_total numeric;
begin
 if p_lease_seconds is null or p_lease_seconds not between 60 and 900 then raise exception 'Invalid automatic lease'using errcode='PT400';end if;
 if exists(select 1 from public.monthly_provider_budget_snapshot(clock_timestamp())
  where recap_internal.monthly_provider_stop_reason(committed_usd,.10,limit_usd) is not null)then
  return jsonb_build_object('claimed',false,'reason','provider_monthly_budget_exhausted');
 end if;
 if p_pilot_release is not null then
  scope := recap_internal.active_automatic_video_pilot(p_pilot_release);
  if scope.reader_id is null or pg_database_size(current_database()) > 420000000
   or not exists(select 1 from recap_internal.automatic_video_pilot enrollment where enrollment.singleton and enrollment.reader_id=scope.reader_id) then
   return jsonb_build_object('claimed',false);
  end if;
  select daily_usd,catch_up_usd into pilot_daily,catch_up_total
    from recap_internal.automatic_video_pilot_spend(date_trunc('day',current_timestamp,'UTC'));
  if pilot_daily + .10 > 1.00 then
   return jsonb_build_object('claimed',false,'reason','analysis_daily_budget_exhausted');
  end if;
 end if;
 select q.*into t from public.automatic_content_tasks q join public.automatic_content_policies ap using(user_id)
 left join recap_internal.automatic_video_pilot_tasks m on m.task_id=q.id
 where ap.enabled and(q.state='queued' or(q.state='running'and q.lease_until<=clock_timestamp()))
  and (case when p_pilot_release is null then m.task_id is null
    else m.task_id is not null and q.user_id=scope.reader_id and (not m.catch_up or catch_up_total + .10 <= 1.50)
     and exists(select 1 from public.reader_collection_source_state source_state
       where (source_state.user_id,source_state.source_id)=(q.user_id,q.source_id)
       and source_state.channel_id=any(scope.channel_ids)) end)
 order by q.created_at,q.update_id,case q.task when'recap'then 0 else 1 end,q.id limit 1;
 if t.id is null then return jsonb_build_object('claimed',false);end if;
 -- Keep the existing workspace -> archive -> global budget -> owner ordering.
 select *into w from public.reader_workspaces where user_id=t.user_id for key share;
 select *into a from public.reader_source_updates where user_id=t.user_id and id=t.update_id for share;
 select *into b from public.content_analysis_budget where id for update;
 select *into op from public.reader_content_analysis_policies where user_id=t.user_id for update;
 select *into p from public.automatic_content_policies where user_id=t.user_id for share;
 select *into t from public.automatic_content_tasks where id=t.id for update skip locked;
 if t.id is null or p.enabled is distinct from true or t.state not in('queued','running')or(t.state='running'and t.lease_until>clock_timestamp())then
  return jsonb_build_object('claimed',false);end if;
 if p_pilot_release is not null and (recap_internal.active_automatic_video_pilot(p_pilot_release)).reader_id is distinct from t.user_id then
  return jsonb_build_object('claimed',false);end if;
 if b.enabled is distinct from true or op.enabled is distinct from true then return jsonb_build_object('claimed',false,'reason','automatic_processing_paused');end if;
 if a.id is null or w.user_id is null or a.source_id is distinct from t.source_id or public.content_analysis_eligible(w.state,a.record)is distinct from true
  or public.content_analysis_source_revision(a.record)is distinct from t.source_revision
  or public.content_analysis_source_fingerprint(w.state,t.source_id)is distinct from t.source_fingerprint then reason:='automatic_source_changed';
 end if;
 utc_day:=date_trunc('day',clock_timestamp()at time zone'UTC')at time zone'UTC';
 select coalesce(sum(greatest(coalesce(actual_usd,maximum_usd),coalesce(observed_usd,0)))filter(where created_at>=utc_day or actual_usd is null),0)
  into global_day from public.reader_content_analysis_calls;
 select coalesce(sum(greatest(coalesce(actual_usd,maximum_usd),coalesce(observed_usd,0)))filter(where created_at>=utc_day or actual_usd is null),0)
  into owner_day from public.reader_content_analysis_calls where user_id=t.user_id;
 if reason is null then
  if global_day+.10>least(b.daily_limit_usd,5)or owner_day+.10>least(op.daily_limit_usd,5)then reason:='analysis_daily_budget_exhausted';
  elsif op.per_call_limit_usd<.10 then reason:='analysis_call_limit';end if;
 end if;
 if t.session_id is not null then
  select *into s from public.keyword_learning_sessions where id=t.session_id for update;
  if reason is null and exists(select 1 from public.keyword_learning_requests r join public.reader_content_analysis_calls c on c.id=r.call_id
   where r.session_id=t.session_id and c.actual_usd is null)then reason:='analysis_unknown_charge_hold';
  elsif reason is null and(s.id is null or s.state<>'released'or s.expires_at<=clock_timestamp())then
   if t.state='queued' and t.error_code='provider_monthly_budget_exhausted' and s.state='released' then
    resumed_at:=clock_timestamp();
    update public.keyword_learning_sessions set budget_resumed_at=resumed_at,expires_at=resumed_at+interval '24 hours'
     where id=s.id returning * into s;
   else reason:='automatic_session_expired';end if;
  end if;
 end if;
 if reason is not null then
  update public.automatic_content_tasks set state='blocked',error_code=reason,lease_token=null,lease_until=null where id=t.id;
  if reason<>'analysis_daily_budget_exhausted'then
   update public.keyword_learning_sessions set state='closed'where id=t.session_id and state<>'closed';
  end if;
  return jsonb_build_object('claimed',false,'reason',reason,'taskId',t.id);
 end if;
 if t.session_id is null then
  insert into public.keyword_learning_sessions(user_id,state,sources,models,maximum_usd,max_calls,expires_at)
   values(t.user_id,'released',jsonb_build_array(jsonb_build_object('ordinal',1,'updateId',t.update_id,'sourceHash',t.content_hash,'sourceRevision',t.source_revision)),
    array['deepseek/deepseek-v4.1-flash-1017','openai/gpt-6.1-sol-pro'],
    p.session_budget_usd,
    p.max_calls,clock_timestamp()+interval'24 hours')returning*into s;
 end if;
 update public.automatic_content_tasks set state='running',session_id=s.id,lease_token=gen_random_uuid(),
  lease_until=clock_timestamp()+make_interval(secs=>p_lease_seconds),lease_claims=lease_claims+1,error_code=null
  where id=t.id returning*into t;
 return jsonb_build_object('claimed',true,'task',to_jsonb(t),'record',t.source_snapshot,'leaseToken',t.lease_token);
end;
$$;

create or replace function public.claim_automatic_content_task(p_lease_seconds integer default 900) returns jsonb
language sql security definer set search_path = '' as $$
  select recap_internal.claim_automatic_content_task(p_lease_seconds,null)
$$;

create function public.claim_automatic_video_pilot_task(p_release text,p_lease_seconds integer default 900) returns jsonb
language sql security definer set search_path = '' as $$
  select case when p_release ~ '^[0-9a-f]{40}$'
    then recap_internal.claim_automatic_content_task(p_lease_seconds,p_release)
    else jsonb_build_object('claimed',false) end
$$;

create function recap_internal.guard_automatic_video_pilot_reservation() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  task_row public.automatic_content_tasks;
  held public.reader_content_analysis_calls;
  scope recap_internal.hourly_youtube_pilot;
  pilot_task recap_internal.automatic_video_pilot_tasks;
  daily numeric;
  catch_up numeric;
begin
  select t.* into task_row from public.automatic_content_tasks t where t.session_id = new.session_id;
  select m.* into pilot_task from recap_internal.automatic_video_pilot_tasks m where m.task_id = task_row.id;
  if pilot_task.task_id is null then return new; end if;

  scope := recap_internal.active_automatic_video_pilot(
    (select h.release from public.hosting_runtime_control h where h.singleton));
  if current_setting('transaction_isolation') <> 'read committed'
    or scope.reader_id is distinct from task_row.user_id or task_row.state <> 'running'
    or task_row.lease_until <= clock_timestamp()
    or not exists(select 1 from public.reader_collection_source_state s
      where (s.user_id,s.source_id) = (task_row.user_id,task_row.source_id) and s.channel_id = any(scope.channel_ids)) then
    raise exception 'Automatic video pilot scope is unavailable' using errcode = 'PT403';
  end if;
  if pg_database_size(current_database()) > 420000000 then
    raise exception 'Automatic video pilot database storage gate' using errcode = 'PT507';
  end if;

  select c.* into held from public.reader_content_analysis_calls c where c.id = new.call_id;
  if held.id is null or held.user_id is distinct from scope.reader_id or held.job_id is not null
    or held.state <> 'reserved' or held.actual_usd is not null or held.maximum_usd is distinct from .10::numeric
    or held.call_key is distinct from new.call_key or held.request_hash is distinct from new.request_hash
    or new.source_ordinal <> 1 or new.source_hash is distinct from task_row.content_hash
    or held.source_revision is distinct from task_row.content_hash
    or (new.request_payload->>'originalKey' like 'automatic-video:v1:' || task_row.task || ':%') is distinct from true then
    raise exception 'Automatic video pilot reservation is outside its task' using errcode = 'PT409';
  end if;

  -- The enclosing reservation RPC already holds the global financial lock.
  -- The request trigger either admits the full next reservation or rolls
  -- it back with the call insert in the same transaction.
  select daily_usd,catch_up_usd into daily,catch_up
    from recap_internal.automatic_video_pilot_spend(date_trunc('day',current_timestamp,'UTC'));
  if pilot_task.catch_up and catch_up + held.maximum_usd > 1.50 then
    raise exception 'Automatic video pilot catch-up budget exhausted' using errcode = 'PT402';
  end if;
  if daily + held.maximum_usd > 1.00 then
    raise exception 'Automatic video pilot daily budget exhausted' using errcode = 'PT429';
  end if;
  insert into recap_internal.automatic_video_pilot_calls(call_id,catch_up) values (held.id,pilot_task.catch_up);
  return new;
end;
$$;

create trigger guard_automatic_video_pilot_reservation before insert on public.keyword_learning_requests
  for each row execute function recap_internal.guard_automatic_video_pilot_reservation();

revoke all on function recap_internal.active_automatic_video_pilot(text),
  recap_internal.automatic_video_pilot_spend(timestamptz), recap_internal.claim_automatic_content_task(integer,text),
  recap_internal.guard_automatic_video_pilot_reservation(), public.sync_automatic_video_pilot(text),
  public.claim_automatic_video_pilot_task(text,integer), public.claim_automatic_content_task(integer)
  from public, anon, authenticated, service_role;
grant execute on function public.sync_automatic_video_pilot(text), public.claim_automatic_video_pilot_task(text,integer),
  public.claim_automatic_content_task(integer) to service_role;

commit;

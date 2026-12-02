-- Enroll the already verified operator pilot reader once. Future collection
-- pilot changes cannot move the daily recap enrollment to another reader.
begin;

create table recap_internal.daily_briefing_pilot (
  singleton boolean primary key default true check(singleton),
  reader_id text not null references public.reader_workspaces(user_id) on delete cascade,
  starts_at timestamptz not null default clock_timestamp()
);
alter table recap_internal.daily_briefing_pilot enable row level security;
revoke all on recap_internal.daily_briefing_pilot from public,anon,authenticated,service_role;
grant select on recap_internal.daily_briefing_pilot to service_role;

insert into recap_internal.daily_briefing_pilot(reader_id)
select h.reader_id from recap_internal.hourly_youtube_pilot h
join public.daily_briefing_schedules s on s.reader_id=h.reader_id and s.enabled
join public.reader_collection_policies p on p.user_id=h.reader_id and p.enabled
where h.singleton and exists(select 1 from public.daily_briefing_control where id and enabled);

-- Bound new snapshots before counting or freezing the inventory. Keep the
-- normal daily period and its late-arrival rules inside the publication floor.
do $$
declare
  definition text;
  inventory_query text := 'for a in select q.*from public.reader_source_updates q where q.user_id=p_reader_id and q.published_at<p_cutoff_at';
  publication_floor text := $floor$
  and q.published_at>=greatest(p_cutoff_at-interval '72 hours',(
    select p.starts_at from recap_internal.daily_briefing_pilot p
    where p.singleton and p.reader_id=p_reader_id))$floor$;
begin
  definition:=pg_get_functiondef('public.daily_briefing_input(text,timestamptz,timestamptz,date)'::regprocedure);
  if length(definition)-length(replace(definition,inventory_query,''))<>length(inventory_query) then
    raise exception 'Unexpected daily briefing inventory query';
  end if;
  execute replace(definition,inventory_query,inventory_query||publication_floor);
end;
$$;

create function public.read_owner_daily_briefing_schedule(p_reader_id text)
returns jsonb language sql stable security invoker set search_path='' as $$
  select jsonb_build_object('enabled',s.enabled and c.enabled,'lastLocalDate',s.last_local_date)
  from recap_internal.daily_briefing_pilot p
  join public.daily_briefing_schedules s on s.reader_id=p.reader_id
  join public.daily_briefing_control c on c.id
  where p.singleton and p.reader_id=p_reader_id;
$$;
revoke all on function public.read_owner_daily_briefing_schedule(text) from public,anon,authenticated,service_role;
grant execute on function public.read_owner_daily_briefing_schedule(text) to service_role;

-- Until an operator has verified an enrollment, the candidate list is empty.
-- In particular, enabled collection policies and signups create no schedules.
create or replace function public.list_daily_briefing_candidates(p_after_reader text default null,p_limit integer default 50)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare result jsonb;
begin
  if p_limit is null or p_limit not between 1 and 100 then
    raise exception 'Invalid daily candidate limit' using errcode='PT400';
  end if;
  select jsonb_build_array(jsonb_build_object(
    'readerId',s.reader_id,'generation',s.generation,'workspaceRevision',w.updated_at,
    'startsAt',greatest(s.starts_at,p.starts_at),'settingsChangedAt',s.settings_changed_at,
    'lastCutoffAt',s.last_cutoff_at,'lastLocalDate',s.last_local_date,'settings',w.state->'settings'
  )) into result
  from recap_internal.daily_briefing_pilot p
  join public.daily_briefing_control c on c.id and c.enabled
  join public.daily_briefing_schedules s on s.reader_id=p.reader_id and s.enabled
  join public.reader_workspaces w on w.user_id=s.reader_id
  where p.singleton and (p_after_reader is null or s.reader_id>p_after_reader);
  return coalesce(result,'[]');
end;
$$;

alter table public.daily_briefings
  drop constraint daily_briefings_status_check,
  add constraint daily_briefings_status_check
    check(status in ('ready','partial','quiet','awaiting_review','failed','deleted'));

create or replace function public.claim_daily_briefing(p_reader_id text,p_generation uuid,p_workspace_revision timestamptz,p_local_date date,p_cutoff_at timestamptz,p_period_start timestamptz)
returns jsonb language plpgsql security invoker set search_path=''as $$
declare w public.reader_workspaces;s public.daily_briefing_schedules;j public.daily_briefing_jobs;stale public.daily_briefing_jobs;payload jsonb;zone text;
begin
 if p_reader_id is null or p_generation is null or p_workspace_revision is null or p_local_date is null or p_cutoff_at is null or p_period_start is null
  or p_cutoff_at>clock_timestamp()or p_cutoff_at-p_period_start not between interval'20 hours'and interval'28 hours'then
  raise exception'Invalid daily cycle'using errcode='PT400';end if;
 select*into w from public.reader_workspaces where user_id=p_reader_id for key share;
 select*into s from public.daily_briefing_schedules where reader_id=p_reader_id for update;
 if w.user_id is null or s.reader_id is null or not s.enabled or s.generation<>p_generation
  or not exists(select 1 from public.daily_briefing_control where id and enabled)
  or not exists(select 1 from recap_internal.daily_briefing_pilot
    where singleton and reader_id=p_reader_id and p_cutoff_at>=starts_at)then return null;end if;
 -- After an outage, preserve interrupted earlier days as failed snapshots
 -- before the latest cycle selects their unconsumed source findings.
 for stale in select old.*from public.daily_briefing_jobs old
  where old.reader_id=p_reader_id and old.generation=s.generation and old.local_date<p_local_date
   and old.state='running'and old.lease_until<=clock_timestamp()
  order by old.local_date,old.id for update loop
  perform public.fail_daily_briefing(stale.id,stale.lease_token,'daily_interrupted_before_later_cycle');
 end loop;
 if exists(select 1 from public.daily_briefing_jobs old where old.reader_id=p_reader_id and old.generation=s.generation
  and old.local_date<p_local_date and old.state='running')then return null;end if;
 select*into s from public.daily_briefing_schedules where reader_id=p_reader_id;
 -- Existing claims retain their frozen settings even when bookmarks or later
 -- settings change. Atomic reset rotates generation and cancels them.
 select*into j from public.daily_briefing_jobs where reader_id=p_reader_id and local_date=p_local_date for update;
 if j.id is not null then
  if j.state<>'running'or j.generation<>s.generation or j.lease_until>clock_timestamp()then return null;end if;
  update public.daily_briefing_jobs set lease_token=gen_random_uuid(),lease_until=clock_timestamp()+interval'5 minutes'where id=j.id returning*into j;
  return jsonb_build_object('id',j.id,'leaseToken',j.lease_token,'input',j.input);
 end if;
 zone:=w.state#>>'{settings,timezone}';
 if w.updated_at<>p_workspace_revision or p_cutoff_at<greatest(s.starts_at,s.settings_changed_at)
  or p_local_date<>(p_cutoff_at at time zone zone)::date
  or(s.last_local_date is not null and p_local_date<=s.last_local_date)
  or(s.last_cutoff_at is not null and p_cutoff_at<s.last_cutoff_at+interval'20 hours')
  or exists(select 1 from public.daily_briefings where reader_id=p_reader_id and local_date=p_local_date)then return null;end if;
 payload:=public.daily_briefing_input(p_reader_id,p_period_start,p_cutoff_at,p_local_date);
 insert into public.daily_briefing_jobs(reader_id,local_date,period_start,cutoff_at,generation,workspace_revision,input,lease_token,lease_until)
  values(p_reader_id,p_local_date,p_period_start,p_cutoff_at,s.generation,w.updated_at,payload,gen_random_uuid(),clock_timestamp()+interval'5 minutes')returning*into j;
 return jsonb_build_object('id',j.id,'leaseToken',j.lease_token,'input',j.input);
end;$$;

create or replace function public.fail_daily_briefing(p_job_id uuid,p_lease_token uuid,p_error_code text)
returns boolean language plpgsql security invoker set search_path=''as $$
declare j public.daily_briefing_jobs;s public.daily_briefing_schedules;settings jsonb;inventory jsonb;source_count integer;checked integer;missing integer;pending integer;snapshot jsonb;
begin
 if p_error_code is null or p_error_code!~'^[a-z][a-z0-9_]{0,79}$'then raise exception'Invalid daily failure reason'using errcode='PT400';end if;
 select*into j from public.daily_briefing_jobs where id=p_job_id;if j.id is null then return false;end if;
 perform 1 from public.reader_workspaces where user_id=j.reader_id for key share;if not found then return false;end if;
 select*into s from public.daily_briefing_schedules where reader_id=j.reader_id for update;
 select*into j from public.daily_briefing_jobs where id=p_job_id for update;
 if s.reader_id is null or not s.enabled or s.generation<>j.generation or j.state<>'running'or j.lease_token is distinct from p_lease_token then return false;end if;
 settings:=j.input->'settings';
 select coalesce(jsonb_agg(u-array['topics','findings']),'[]')into inventory from jsonb_array_elements(j.input->'updates')u;
 source_count:=jsonb_array_length(j.input->'sources');select count(*)into checked from jsonb_array_elements(j.input->'sources')src where src->>'state'='checked';
 select count(*)filter(where u->>'state'='content_missing'),count(*)filter(where u->>'state'='awaiting_review')
 into missing,pending from jsonb_array_elements(inventory)u;
 snapshot:=jsonb_build_object('version',1,'mode','approved_findings','languageMode','original_approved_wording','localDate',j.local_date,'periodStart',j.period_start,'cutoffAt',j.cutoff_at,
  'timezone',settings->'timezone','deliveryTime',settings->'deliveryTime','recapLanguage',settings->'recapLanguage','interfaceLanguage',settings->'interfaceLanguage','interests',settings->'interests','topics','[]'::jsonb,
  'coverage',jsonb_build_object('followedSources',source_count,'checkedSources',checked,'updatedSources',(select count(distinct u->>'sourceId')from jsonb_array_elements(inventory)u),
   'includedUpdates',0,'availableUpdates',jsonb_array_length(inventory),'pendingReviewUpdates',pending,'missingContentUpdates',missing,'omittedUpdates',j.input->'omittedUpdates','sources',j.input->'sources'),
  'allUpdates',inventory,'notice','This daily briefing could not be completed safely ('||p_error_code||'). No new wording was published. Source items remain available.','correction',null);
 insert into public.daily_briefings(id,reader_id,local_date,period_start,cutoff_at,status,snapshot,workspace_revision,generation)
  values(j.id,j.reader_id,j.local_date,j.period_start,j.cutoff_at,'failed',snapshot,j.workspace_revision,j.generation)on conflict(reader_id,local_date)do nothing;
 update public.daily_briefing_jobs set state='failed',lease_token=null,lease_until=null where id=j.id;
 update public.daily_briefing_schedules set last_cutoff_at=greatest(last_cutoff_at,j.cutoff_at),last_local_date=greatest(last_local_date,j.local_date) where reader_id=j.reader_id;
 return true;
end;$$;

commit;

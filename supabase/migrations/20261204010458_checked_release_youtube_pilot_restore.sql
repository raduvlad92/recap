begin;

-- Keep the scope identity in the release checkpoint as a digest. Operational
-- counters can advance while work drains, so only include configuration.
create function recap_internal.hosting_release_pilot_receipt() returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  pilot recap_internal.hourly_youtube_pilot;
  envelope public.collection_budget_reservations;
  policy public.reader_collection_policies;
  followed jsonb;
  budget jsonb;
  daily_enabled boolean;
  identity jsonb;
  busy boolean;
begin
  select * into pilot from recap_internal.hourly_youtube_pilot where singleton;
  if not found then return jsonb_build_object('state','absent','ready',true,'busy',false); end if;

  identity := jsonb_build_object('scope',to_jsonb(pilot)-array['epoch','release']);
  if pilot.recurring then
    select * into envelope from public.collection_budget_reservations where id=pilot.envelope_id;
    select * into policy from public.reader_collection_policies where user_id=pilot.reader_id;
    select coalesce(jsonb_agg(jsonb_build_array(s.channel_id,s.source_id,s.fingerprint)
      order by s.channel_id collate "C",s.source_id collate "C"),'[]'::jsonb) into followed
      from public.reader_collection_source_state s join public.reader_workspaces w on w.user_id=s.user_id
      where s.user_id=pilot.reader_id and s.channel_id=any(pilot.channel_ids) and w.state->'followedSourceIds' ? s.source_id;
    budget := public.read_monthly_provider_budget();
    daily_enabled := (public.read_owner_daily_briefing_schedule(pilot.reader_id)->>'enabled')::boolean;
    busy := exists(select 1 from public.reader_collection_provider_jobs where state in ('launch_claimed','running'));
    identity := identity || jsonb_build_object(
      'envelope',jsonb_build_array(envelope.account_id,envelope.request_key,envelope.kind,envelope.state,envelope.maximum_usd),
      'reader',jsonb_build_array(policy.enabled,policy.provider_enabled,policy.daily_limit_usd,policy.lifetime_limit_usd),
      'followed',followed,'dailyEnabled',daily_enabled,
      'monthly',jsonb_build_array(budget->'operatingLimitUsd',budget->'limitUsd'));
  end if;
  return jsonb_build_object('state',case when pilot.recurring then 'recurring' else 'one-day' end,
    'epoch',pilot.epoch,'release',pilot.release,
    'digest',encode(sha256(convert_to(identity::text,'UTF8')),'hex'),
    'busy',coalesce(busy,false),
    'ready',not pilot.recurring or coalesce(
      pilot.channel_ids=array['UCdBK94H6oZT2Q7l0-b0xmMg','UCeeFfhMcJa1kjtfZAGskOCA','UChIs72whgZI9w6d6FhwGGHA']
      and jsonb_array_length(followed)=3
      and (select count(distinct value->>0) from jsonb_array_elements(followed))=3
      and envelope.account_id='source-proof' and envelope.request_key='hourly.youtube-tech-pilot.v1'
      and envelope.kind='envelope' and envelope.state='held' and envelope.maximum_usd=2.50
      and policy.enabled and policy.provider_enabled and policy.daily_limit_usd=.20 and policy.lifetime_limit_usd=3.50
      and daily_enabled
      and (budget->>'operatingLimitUsd')::numeric=18 and (budget->>'limitUsd')::numeric=20
      and (budget->>'paused')::boolean=false,false));
end
$$;

create function public.read_hosting_release_pilot_status(p_drain boolean default false) returns jsonb
language sql stable security definer set search_path='' as $$
  select (case when p_drain then public.read_hosting_release_drain_status() else public.read_hosting_release_status() end)
    || jsonb_build_object('pilot',recap_internal.hosting_release_pilot_receipt());
$$;

-- The ordinary controller calls this only after promotion and readback. The
-- old scope and new control token are required together, so generic resume
-- cannot accidentally serve as a fallback for drift.
create function public.resume_hosting_release_with_pilot_checked(
  p_epoch bigint,p_release text,p_expected_revision uuid,p_resume_revision uuid,p_pilot jsonb
) returns jsonb
language plpgsql security definer set search_path='' set lock_timeout='2s' as $$
declare
  control public.hosting_runtime_control;
  pilot recap_internal.hourly_youtube_pilot;
  receipt jsonb;
  attached jsonb := p_pilot;
  result jsonb;
begin
  if current_setting('transaction_isolation')<>'read committed' then
    raise exception 'Release requires read committed' using errcode='PT409';
  end if;
  select * into strict control from public.hosting_runtime_control where singleton for update;
  if p_epoch is null or p_release is null or p_expected_revision is null or p_resume_revision is null
    or p_expected_revision=p_resume_revision or control.owner<>'cloudflare' or not control.old_host_fenced
    or control.epoch<>p_epoch or control.release<>p_release
    or coalesce(p_pilot->>'state','') not in ('absent','one-day','recurring') then
    raise exception 'release_pilot_control_changed' using errcode='PT409';
  end if;

  select * into pilot from recap_internal.hourly_youtube_pilot where singleton for update;
  if p_pilot->>'state'='recurring' then
    attached := p_pilot || jsonb_build_object('epoch',p_epoch,'release',p_release);
  end if;
  if not control.paused and control.release_revision=p_resume_revision then
    result := public.read_hosting_release_pilot_status();
    if (result->'pilot')-array['ready','busy'] is distinct from attached then
      raise exception 'release_pilot_scope_changed' using errcode='PT409';
    end if;
    return result;
  end if;
  if not control.paused or control.release_revision<>p_expected_revision
    or exists(select 1 from public.hosting_work where state in ('queued','running')) then
    raise exception 'release_pilot_control_changed' using errcode='PT409';
  end if;

  if p_pilot->>'state'='recurring' then
    -- Same lock order as checked hourly reservations. Reusing an existing
    -- envelope skips the insertion trigger that normally locks monthly spend.
    perform 1 from public.reader_workspaces where user_id=pilot.reader_id for share;
    perform 1 from public.reader_collection_policies where user_id=pilot.reader_id for update;
    perform 1 from public.reader_collection_source_state
      where user_id=pilot.reader_id and channel_id=any(pilot.channel_ids) for share;
    -- Briefing writers take the workspace before the schedule. Hold the
    -- enrollment, schedule and global gate through the resume commit.
    perform 1 from public.daily_briefing_schedules where reader_id=pilot.reader_id for share;
    if not found then raise exception 'release_pilot_gates_changed' using errcode='PT409'; end if;
    perform 1 from recap_internal.daily_briefing_pilot where singleton and reader_id=pilot.reader_id for share;
    if not found then raise exception 'release_pilot_gates_changed' using errcode='PT409'; end if;
    perform 1 from public.daily_briefing_control where id for share;
    if not found then raise exception 'release_pilot_gates_changed' using errcode='PT409'; end if;
    perform 1 from public.collection_budget_accounts where id='source-proof' for update;
    perform 1 from public.collection_budget_reservations where id=pilot.envelope_id for share;
    perform public.lock_monthly_provider_budget();
  end if;
  receipt := recap_internal.hosting_release_pilot_receipt();
  if receipt-array['ready','busy'] is distinct from p_pilot then
    raise exception 'release_pilot_scope_changed' using errcode='PT409';
  end if;

  if p_pilot->>'state'='recurring' then
    if not ((pilot.epoch=p_epoch-1 and pilot.release<>p_release)
        or (pilot.epoch=p_epoch and pilot.release=p_release)) then
      raise exception 'release_pilot_control_changed' using errcode='PT409';
    end if;
    if (receipt->>'ready')::boolean is distinct from true then
      raise exception 'release_pilot_gates_changed' using errcode='PT409';
    end if;
    if (receipt->>'busy')::boolean is distinct from false then
      raise exception 'release_pilot_provider_work_pending' using errcode='PT409';
    end if;
    result := public.restore_hourly_youtube_pilot_checked(p_epoch,p_release,p_expected_revision,p_resume_revision,
      pilot.reader_id,pilot.channel_ids,true,pilot.proof_day);
    if result->>'envelopeId' is distinct from pilot.envelope_id::text then
      raise exception 'release_pilot_envelope_changed' using errcode='PT409';
    end if;
  else
    perform public.advance_hosting_release_checked(p_epoch,p_release,p_expected_revision,p_release,true,p_resume_revision);
  end if;

  result := public.read_hosting_release_pilot_status();
  if (result->'pilot')-array['ready','busy'] is distinct from attached then
    raise exception 'release_pilot_scope_changed' using errcode='PT409';
  end if;
  return result;
end
$$;

revoke all on function recap_internal.hosting_release_pilot_receipt() from public,anon,authenticated,service_role;
revoke all on function public.read_hosting_release_pilot_status(boolean),
  public.resume_hosting_release_with_pilot_checked(bigint,text,uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.read_hosting_release_pilot_status(boolean),
  public.resume_hosting_release_with_pilot_checked(bigint,text,uuid,uuid,jsonb) to service_role;

commit;

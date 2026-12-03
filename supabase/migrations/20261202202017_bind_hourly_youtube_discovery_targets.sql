begin;

alter table public.reader_collection_provider_jobs
  add column discovery_targets jsonb,
  add constraint reader_collection_discovery_targets check (
    case when discovery_targets is null then true
      when jsonb_typeof(discovery_targets) = 'array' then
        jsonb_array_length(discovery_targets) between 1 and 3
        and item_key like 'youtube-discovery:%'
      else false end
  );

create function recap_internal.bind_hourly_youtube_discovery_targets()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.discovery_targets is distinct from old.discovery_targets and
    (old.discovery_targets is not null or old.state <> 'launch_claimed' or old.provider_run_id is not null) then
    raise exception 'Discovery targets cannot change after binding or launch' using errcode = 'PT409';
  end if;
  return new;
end;
$$;
revoke all on function recap_internal.bind_hourly_youtube_discovery_targets() from public, anon, authenticated;

create trigger bind_hourly_youtube_discovery_targets
  before update of discovery_targets on public.reader_collection_provider_jobs
  for each row execute function recap_internal.bind_hourly_youtube_discovery_targets();

create function public.reserve_hourly_youtube_rss_discovery(
  p_check_id uuid,p_lease_token uuid,p_item_key text,p_job_id uuid,p_maximum_usd numeric,p_utc_day date,p_targets jsonb
)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare reservation jsonb;
begin
  if p_targets is null or p_item_key is null or p_item_key not like 'youtube-discovery:%' then
    raise exception 'RSS discovery requires a bounded target list' using errcode = 'PT400';
  end if;
  reservation := public.reserve_hourly_youtube_pilot(p_check_id,p_lease_token,p_item_key,p_job_id,p_maximum_usd,p_utc_day);
  if reservation->'claimed' = 'true'::jsonb then
    update public.reader_collection_provider_jobs
      set discovery_targets=p_targets where id=(reservation->>'id')::uuid;
    if not found then raise exception 'Discovery reservation was not available' using errcode = 'PT409'; end if;
  end if;
  return reservation;
end;
$$;
revoke all on function public.reserve_hourly_youtube_rss_discovery(uuid,uuid,text,uuid,numeric,date,jsonb) from public, anon, authenticated;
grant execute on function public.reserve_hourly_youtube_rss_discovery(uuid,uuid,text,uuid,numeric,date,jsonb) to service_role;

commit;

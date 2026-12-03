begin;

create table recap_internal.daily_pipeline_receipts (
  utc_day date primary key,
  morning jsonb check (jsonb_typeof(morning) = 'object' and octet_length(morning::text) <= 8192),
  evening jsonb check (jsonb_typeof(evening) = 'object' and octet_length(evening::text) <= 8192),
  check (morning is not null or evening is not null)
);
alter table recap_internal.daily_pipeline_receipts enable row level security;
revoke all on recap_internal.daily_pipeline_receipts from public, anon, authenticated, service_role;

-- The receipt keeps only aggregate facts. Target, reader and provider identities
-- stay in their original tables and are used here only to join exact evidence.
create function recap_internal.measure_daily_pipeline(p_slot timestamptz, p_storage_bytes bigint, p_filesystem_bytes bigint)
returns jsonb language sql stable set search_path = '' as $$
  with bounds as (
    select date_trunc('hour', p_slot, 'UTC') as last_hour,
      date_trunc('day', p_slot, 'UTC') + interval '7 hours' as cutoff,
      date_trunc('day', p_slot, 'UTC') + interval '19 hours'
        - case when extract(hour from p_slot at time zone 'UTC') = 7 then interval '24 hours' else interval '0' end as evening_slot
  ), hourly as materialized (
    select slot.at, h.created_at, h.updated_at,
      h.state = 'completed' and h.lease_until is not null
        and h.updated_at between slot.at and slot.at + interval '15 minutes' as completed
    from bounds b
    cross join lateral generate_series(b.last_hour - interval '23 hours', b.last_hour, interval '1 hour') slot(at)
    left join public.hosting_work h on h.kind = 'hourly-collection'
      and h.created_at >= slot.at and h.created_at < slot.at + interval '15 minutes'
      and h.key = 'cron:hourly-collection:' || h.epoch || ':' || floor(extract(epoch from slot.at) / 300)::bigint
  ), transport as (
    select count(*) filter (where done = 1) as on_time,
      (select count(*) from public.hosting_work w where w.kind = 'hourly-collection'
        and ((w.state = 'running' and coalesce(w.lease_until, w.updated_at + interval '15 minutes') <= statement_timestamp())
          or (w.state = 'queued' and w.created_at <= statement_timestamp() - interval '15 minutes'))) as stuck
    from (select at, count(*) filter (where completed) as done from hourly group by at) slots
  ), pilot as (
    select p.* from recap_internal.hourly_youtube_pilot p
    join public.hosting_runtime_control c on c.singleton and (c.epoch,c.release) = (p.epoch,p.release)
    where p.singleton and p.recurring and cardinality(p.channel_ids) = 3
  ), source_checks as materialized (
    select p.reader_id, p.envelope_id, channel.id as channel_id, b.evening_slot,
      check_row.details, check_row.finished_at, check_row.status
    from pilot p cross join bounds b cross join lateral unnest(p.channel_ids) channel(id)
    left join lateral (
      select c.details, c.finished_at, c.status
      from public.reader_collection_checks c
      join public.reader_collection_source_state s using (user_id,source_id)
      join hourly h on h.at = b.evening_slot and h.completed
        and c.started_at between h.created_at and h.updated_at and c.finished_at <= h.updated_at
      where c.user_id = p.reader_id and s.channel_id = channel.id
      order by c.started_at desc, c.id desc limit 1
    ) check_row on true
  ), discovery as materialized (
    select s.*, j.id as reservation_job, j.source_id, j.discovery_targets,
      j.created_at, j.provider_run_id,
      d.provider_job_id = j.id as in_pilot_ledger
    from source_checks s
    left join public.reader_collection_provider_jobs j on j.user_id = s.reader_id
      and j.item_key = 'youtube-discovery:' || s.channel_id || ':' || (s.evening_slot at time zone 'UTC')::date
    left join recap_internal.hourly_youtube_pilot_daily d on d.envelope_id = s.envelope_id
      and d.channel_id = s.channel_id and d.utc_day = (s.evening_slot at time zone 'UTC')::date and d.stage = 'discovery'
  ), launch_counts as (
    select channel_id, count(reservation_job) as reservations, count(distinct provider_run_id) as launched,
      count(*) filter (where in_pilot_ledger and provider_run_id is not null and jsonb_typeof(discovery_targets) = 'array'
        and exists (select 1 from hourly h where h.at = d.evening_slot and h.completed and d.created_at between h.created_at and h.updated_at)) as on_time,
      coalesce(bool_or(details->>'discoveryStatus' = 'rss_no_due_uploads' and details->'rssDueUploads' = '0'::jsonb
        and details->'rssInvalidRows' = '0'::jsonb and finished_at is not null and status in ('unchanged','collected','partial')), false) as quiet,
      coalesce(bool_or(details->'rssDueUploads' = details->'rssTargetedUploads'
        and details->'rssInvalidRows' = '0'::jsonb and finished_at is not null and status in ('unchanged','collected','partial')), false) as full_target_set
    from discovery d group by channel_id
  ), targets as (
    select distinct d.reader_id, d.source_id, target->>'videoId' as video_id
    from discovery d cross join lateral jsonb_array_elements(d.discovery_targets) target
    where in_pilot_ledger and provider_run_id is not null
  ), archive_counts as (
    select count(*) as targets, count(*) filter (where video_id ~ '^[A-Za-z0-9_-]{11}$' and exists (
      select 1 from public.reader_collection_seen_items seen
      join public.reader_source_updates a on (a.user_id,a.id) = (seen.user_id,seen.archive_id)
      where seen.user_id = t.reader_id and seen.source_id = t.source_id and seen.item_key = 'youtube:' || t.video_id
        and public.hourly_item_key(a.record->>'url') = seen.item_key
    )) as archived from targets t
  ), arrivals as materialized (
    select a.user_id, a.id, a.record, encode(sha256(convert_to(a.record->>'content','UTF8')),'hex') as hash,
      a.record->>'contentKind' = 'transcript' and public.content_analysis_eligible(w.state,a.record) as eligible
    from pilot p cross join bounds b
    join public.reader_collection_source_state s on s.user_id = p.reader_id and s.channel_id = any(p.channel_ids)
    join public.reader_source_updates a using (user_id,source_id)
    join public.reader_workspaces w using (user_id)
    where a.collected_at >= date_trunc('day',b.evening_slot,'UTC') and a.collected_at <= statement_timestamp()
      and a.record->>'format' = 'video' and a.record->'isShort' is distinct from 'true'::jsonb
      and coalesce(a.record#>>'{videoFormat,kind}','unknown') in ('regular','unknown')
  ), budget as materialized (
    select public.read_monthly_provider_budget() as value,
      p.daily_usd + .10 > 1.00 as pilot_day_capped
    from recap_internal.automatic_video_pilot_spend(date_trunc('day',statement_timestamp(),'UTC')) p
  ), analysis as materialized (
    select a.*, task.kind, t.id as task_id, t.session_id, t.state, t.review_count, t.content_hash,
      case when task.kind = 'keywords' then public.content_analysis_keyword_provenance(a.record)#>>'{}' = a.hash
        else a.record#>>'{videoSummary,captionHash}' = a.hash and a.record#>>'{videoSummary,status}' = 'ready' end as already_analyzed,
      t.error_code in ('analysis_budget_exhausted','analysis_daily_budget_exhausted','analysis_call_limit',
        'analysis_input_limit','automatic_video_recap_budget_insufficient','provider_monthly_budget_exhausted')
      or (t.state = 'queued' and (b.pilot_day_capped or (b.value->>'committedUsd')::numeric + .10 > (b.value->>'operatingLimitUsd')::numeric)) as capped,
      t.state = 'running' and t.lease_until <= statement_timestamp() as expired
    from arrivals a cross join budget b cross join (values ('keywords'),('recap')) task(kind)
    left join public.automatic_content_tasks t on (t.user_id,t.update_id,t.content_hash,t.task) = (a.user_id,a.id,a.hash,task.kind)
    where a.eligible
  ), analysis_counts as (
    select count(*) as expected, count(*) filter (where task_id is not null) as tasks,
      count(*) filter (where capped) as capped,
      count(*) filter (where state in ('queued','running') and capped is not true and expired is not true) as pending,
      count(*) filter (where already_analyzed is not true and (task_id is null or expired
        or (state in ('failed','blocked') and capped is not true))) as gaps,
      (select count(*) from arrivals where eligible is not true) as ineligible
    from analysis
  ), draft_tasks as materialized (
    select t.id as task_id, t.user_id, t.update_id, t.content_hash, t.task, t.state, t.review_count, t.session_id, t.error_code
    from pilot p cross join bounds b
    join public.automatic_content_tasks t on t.user_id = p.reader_id
    join recap_internal.automatic_video_pilot_tasks marker on marker.task_id = t.id
    where t.updated_at >= date_trunc('day',b.evening_slot,'UTC')
  ), keyword_counts as (
    select coalesce(sum(a.review_count),0) as expected,
      coalesce(sum(counts.drafts),0) as drafts, coalesce(sum(counts.exact),0) as exact
    from draft_tasks a left join lateral (
      select count(*) filter (where char_length(r.proposal->>'label') > 0
        and strpos(r.source_snapshot->>'content',r.proposal->>'label') > 0) as exact,
        count(*) as drafts
      from public.admin_analysis_reviews r where (r.user_id,r.update_id,r.content_hash) = (a.user_id,a.update_id,a.content_hash)
        and r.kind = 'keyword' and r.provenance->>'sessionId' = a.session_id::text
    ) counts on true
    where a.task = 'keywords' and a.state = 'review'
  ), checker_prompts as materialized (
    select a.task_id, case when r.request_payload#>>'{request,prompt}' is json object
      then (r.request_payload#>>'{request,prompt}')::jsonb end as prompt
    from draft_tasks a join public.keyword_learning_requests r on r.session_id = a.session_id and r.source_hash = a.content_hash
    where a.task = 'recap' and r.request_payload->>'originalKey' like 'automatic-video:v1:recap:check:%'
      and r.completed and r.error_code is null and jsonb_typeof(r.result#>'{value,verdicts}') = 'array'
      and (a.state = 'review' or (a.state = 'blocked' and a.error_code = 'automatic_recap_empty_requires_review'))
  ), checked_claims as (
    select distinct p.task_id, finding->>'text' as claim, finding#>>'{evidenceSpan,quoteHash}' as quote_hash
    from checker_prompts p cross join lateral jsonb_array_elements(case
      when jsonb_typeof(p.prompt->'findings') = 'array' then p.prompt->'findings' else '[]'::jsonb end) finding
    where p.prompt->>'task' = 'recap_check' and length(finding->>'text') > 0
      and finding#>>'{evidenceSpan,quoteHash}' ~ '^[a-f0-9]{64}$'
  ), kept_claims as (
    select a.task_id, point->>'text' as claim,
      encode(sha256(convert_to(point->>'evidenceQuote','UTF8')),'hex') as quote_hash
    from draft_tasks a join public.admin_analysis_reviews r on r.dedupe_key = 'automatic:' || a.task_id || ':recap'
    cross join lateral jsonb_array_elements(case
      when jsonb_typeof(r.proposal->'highlights') = 'array' then r.proposal->'highlights' else '[]'::jsonb end) point
    where a.task = 'recap' and a.state = 'review'
  ), quality as (
    select count(*) as checked, count(k.task_id) as passed,
      round(100.0 * count(k.task_id) / nullif(count(*),0),2) as pass_percent,
      (select count(*) from kept_claims) as kept
    from checked_claims c left join kept_claims k using (task_id,claim,quote_hash)
  ), recap as (
    select s.status, jsonb_array_length(s.snapshot->'topics') as topics,
      j.state = 'finished' and s.snapshot->>'failureCode' is null
        and coalesce(s.snapshot->>'notice','') not like 'This daily briefing could not be completed safely (%'
        and s.status in ('ready','partial','quiet','awaiting_review')
        and s.created_at <= b.cutoff + interval '15 minutes'
        and exists (select 1 from public.hosting_work h where h.kind = 'daily-briefing' and h.state = 'completed'
          and h.key ~ '^cron:daily-briefing:' and h.created_at >= b.cutoff and h.updated_at <= b.cutoff + interval '15 minutes'
          and h.created_at <= j.created_at and s.created_at between j.created_at and h.updated_at) as ok
    from recap_internal.daily_briefing_pilot p cross join bounds b
    join public.daily_briefing_schedules e on e.reader_id = p.reader_id and e.enabled
    join public.daily_briefings s on s.reader_id = p.reader_id and s.local_date = (b.cutoff at time zone 'UTC')::date
      and s.cutoff_at = b.cutoff and s.deleted_at is null
    join public.daily_briefing_jobs j on (j.id,j.reader_id,j.local_date,j.cutoff_at) = (s.id,s.reader_id,s.local_date,s.cutoff_at)
    where p.singleton and exists (select 1 from public.daily_briefing_control where id and enabled)
  ), storage as (
    select greatest(pg_database_size(current_database()), p_storage_bytes) as database_bytes,
      p_filesystem_bytes as filesystem_bytes
  )
  select jsonb_build_object('observedAt',statement_timestamp(),
    'failures', array_remove(array[
      case when t.on_time <> 24 or t.stuck > 0 then 'hourly_collection' end,
      case when (select count(*) from launch_counts where (reservations = 1 and launched = 1 and on_time = 1) or (quiet and reservations = 0)) <> 3 then 'evening_discovery' end,
      case when a.archived <> a.targets or (select count(*) from launch_counts
        where (full_target_set and reservations = 1 and launched = 1 and on_time = 1) or (quiet and reservations = 0)) <> 3 then 'rss_archive' end,
      case when ac.gaps > 0 or ac.ineligible > 0 or not exists(select 1 from pilot) then 'analysis_tasks' end,
      case when q.passed <> q.kept or (q.checked > 0 and q.passed * 100 < q.checked * 60) then 'checker_pass_rate' end,
      case when k.exact <> k.expected or k.drafts <> k.expected then 'keyword_citations' end,
      case when not coalesce((select ok from recap),false) then 'daily_recap' end,
      case when (b.value->>'operatingLimitUsd')::numeric is distinct from 18 or (b.value->>'limitUsd')::numeric is distinct from 20
        or coalesce((b.value->>'committedUsd')::numeric >= 18,true) then 'monthly_spend' end,
      case when s.database_bytes is null or s.database_bytes > 420000000 then 'database_storage' end,
      case when s.filesystem_bytes is null or s.filesystem_bytes < 300000000 then 'filesystem_storage' end
    ],null),
    'hourly',to_jsonb(t), 'evening',(select jsonb_build_object('channels',count(*),'launched',sum(launched),'quiet',count(*) filter(where quiet)) from launch_counts),
    'archive',to_jsonb(a), 'analysis',to_jsonb(ac), 'checker',to_jsonb(q), 'keywords',to_jsonb(k),
    'recap',(select to_jsonb(recap) from recap), 'budget',b.value - array['lastRefusal','alerts'], 'storage',to_jsonb(s))
  from transport t cross join archive_counts a cross join analysis_counts ac cross join quality q
  cross join keyword_counts k cross join budget b cross join storage s;
$$;
revoke all on function recap_internal.measure_daily_pipeline(timestamptz,bigint,bigint) from public, anon, authenticated, service_role;

create function public.record_daily_pipeline_check(p_epoch bigint, p_release text, p_slot timestamptz,
  p_database_bytes bigint, p_filesystem_bytes bigint)
returns boolean language plpgsql security definer set search_path = '' set lock_timeout = '2s' as $$
declare
  control public.hosting_runtime_control;
  run_day date := (p_slot at time zone 'UTC')::date;
  local_tick time := (p_slot at time zone 'UTC')::time;
  is_morning boolean := local_tick = time '07:20';
  evidence jsonb;
begin
  if p_slot is null or local_tick not in (time '07:20', time '20:30')
    or p_slot > statement_timestamp() + interval '1 minute' or p_slot < statement_timestamp() - interval '20 minutes'
    or p_database_bytes < 1 or p_filesystem_bytes < 0 then
    raise exception 'Invalid daily pipeline checkpoint' using errcode = 'PT400';
  end if;
  select * into strict control from public.hosting_runtime_control where singleton for share;
  if control.owner <> 'cloudflare' or control.paused or not control.old_host_fenced
    or control.epoch is distinct from p_epoch or control.release is distinct from p_release then
    raise exception 'Daily pipeline checkpoint is fenced' using errcode = 'PT409';
  end if;
  if exists (select 1 from recap_internal.daily_pipeline_receipts r where r.utc_day = run_day
    and (case when is_morning then r.morning else r.evening end) is not null) then return true; end if;
  evidence := recap_internal.measure_daily_pipeline(p_slot,p_database_bytes,p_filesystem_bytes);
  insert into recap_internal.daily_pipeline_receipts(utc_day,morning,evening)
  values (run_day,case when is_morning then evidence end,case when not is_morning then evidence end)
  on conflict (utc_day) do update set
    morning = coalesce(daily_pipeline_receipts.morning,excluded.morning),
    evening = coalesce(daily_pipeline_receipts.evening,excluded.evening)
  where (is_morning and daily_pipeline_receipts.morning is null) or (not is_morning and daily_pipeline_receipts.evening is null);
  return true;
end;
$$;
revoke all on function public.record_daily_pipeline_check(bigint,text,timestamptz,bigint,bigint) from public, anon, authenticated, service_role;
grant execute on function public.record_daily_pipeline_check(bigint,text,timestamptz,bigint,bigint) to service_role;

-- Use the latest due result of each phase. A skipped execution cannot leave a
-- previous healthy result in place indefinitely. Never return private metrics.
create function public.read_daily_pipeline_health()
returns jsonb language sql stable security definer set search_path = '' as $$
  with now_utc as (select statement_timestamp() at time zone 'UTC' as at),
  phases as (
    select (select morning from recap_internal.daily_pipeline_receipts where utc_day = at::date - (at::time < time '07:25')::int) as morning,
      (select evening from recap_internal.daily_pipeline_receipts where utc_day = at::date - (at::time < time '20:35')::int) as evening
    from now_utc
  ), failures as (
    select distinct name from phases cross join lateral jsonb_array_elements_text(
      coalesce(morning->'failures','["receipt_missing"]'::jsonb) || coalesce(evening->'failures','["receipt_missing"]'::jsonb)) name
  )
  select jsonb_build_object('status',case when count(*) = 0 then 'ok' else 'degraded' end,
    'failingChecks',coalesce(jsonb_agg(name order by name),'[]'::jsonb)) from failures;
$$;
revoke all on function public.read_daily_pipeline_health() from public, anon, authenticated, service_role;
grant execute on function public.read_daily_pipeline_health() to service_role;

commit;

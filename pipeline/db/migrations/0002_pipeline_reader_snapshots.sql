-- Phase 3 preparation. The existing recap service row selects both read paths.
-- This migration does not enable that row or alter saved briefings.
begin;

create function recap_internal.pipeline_followed_channels(p_reader_id text, p_workspace jsonb)
returns table(source_id text, source_name text, channel_id text, show_shorts boolean)
language sql stable security invoker set search_path = '' as $$
  select distinct on (c.channel_id) s.value->>'id', left(coalesce(nullif(s.value->>'name', ''), 'Source'), 160), c.channel_id,
    coalesce(p_workspace#>>array['sourcePreferences', s.value->>'id', 'showShorts'], 'true') <> 'false'
  from jsonb_array_elements(coalesce(p_workspace->'customSources', '[]')) s
  left join public.reader_collection_source_state saved on saved.user_id = p_reader_id
    and saved.source_id = s.value->>'id'
    and saved.fingerprint = md5(concat_ws(chr(10), 'YouTube', coalesce(s.value->>'url', ''), coalesce(s.value->>'feedUrl', '')))
  join public.pipeline_channels c on c.channel_id = coalesce(
    substring(s.value->>'url' from '^https://(?:www\.|m\.)?youtube\.com/channel/(UC[A-Za-z0-9_-]{22})(?:[/?#]|$)'),
    saved.channel_id)
  where p_workspace->'followedSourceIds' ? (s.value->>'id')
    and s.value->>'platform' = 'YouTube' and s.value->>'status' is distinct from 'sample'
    and c.enabled
  order by c.channel_id, s.value->>'id';
$$;

-- Keep checked text tied to the exact numbered segments currently stored. A
-- cutoff may admit only evidence that was discovered and published by then.
create function recap_internal.pipeline_video_findings(p_video_id text, p_cutoff timestamptz)
returns table(id bigint, version text, checker_version text, sort_order smallint, text text, quote text,
  segment_from integer, segment_to integer, start_seconds numeric, content_hash text, available_at timestamptz)
language sql stable security invoker set search_path = '' as $$
  select t.id, t.version, t.checker_version, t.position, t.text, t.quote,
    t.segment_from, t.segment_to, t.start_seconds, tr.text_sha256,
    greatest(v.created_at, v.owner_decided_at, tr.ready_at, draft.created_at, video.discovered_at)
  from public.pipeline_published_takeaways t
  join public.pipeline_takeaways draft on draft.id = t.id
  join public.pipeline_videos video on video.video_id = t.video_id
  join public.pipeline_transcripts tr on tr.video_id = t.video_id and tr.status = 'ready'
  join public.pipeline_verdicts v on v.item_type = 'takeaway' and v.item_id = t.id
    and v.video_id = t.video_id and v.checker_version = t.checker_version
  where t.video_id = p_video_id and video.is_short is distinct from true
    and greatest(v.created_at, v.owner_decided_at, tr.ready_at, draft.created_at, video.discovered_at) <= p_cutoff
    and btrim(t.text) <> '' and cardinality(regexp_split_to_array(btrim(t.text), '[[:space:]]+')) <= 38
    and t.quote = (
      select string_agg(s.value->>'text', ' ' order by s.ordinality)
      from jsonb_array_elements(tr.segments) with ordinality s
      where s.ordinality between t.segment_from and t.segment_to
      having count(*) = t.segment_to - t.segment_from + 1
    );
$$;

create function recap_internal.pipeline_video_keywords(p_video_id text, p_cutoff timestamptz)
returns table(name text, kind text, relevance numeric)
language sql stable security invoker set search_path = '' as $$
  select k.name, k.kind, k.relevance
  from public.pipeline_published_keywords k
  join public.pipeline_keywords draft on draft.id = k.id
  join public.pipeline_videos video on video.video_id = k.video_id
  join public.pipeline_transcripts tr on tr.video_id = k.video_id and tr.status = 'ready'
  join public.pipeline_verdicts v on v.item_type = 'keyword' and v.item_id = k.id
    and v.video_id = k.video_id and v.checker_version = k.checker_version
  where k.video_id = p_video_id and video.is_short is distinct from true
    and greatest(v.created_at, v.owner_decided_at, tr.ready_at, draft.created_at, video.discovered_at) <= p_cutoff
    and exists (select 1 from jsonb_array_elements(tr.segments) with ordinality s
      where s.ordinality = any(k.segments) and strpos(s.value->>'text', k.name) > 0);
$$;

create function recap_internal.pipeline_update_id(p_source_id text, p_video_id text) returns text
language sql immutable security invoker set search_path = '' as $$
  select 'hourly-' || left(encode(sha256(convert_to(p_source_id || chr(10) || 'youtube:' || p_video_id, 'UTF8')), 'hex'), 32);
$$;

-- Authenticated by the application before calling this service-role-only RPC.
create function public.pipeline_reader_cards(p_reader_id text, p_before timestamptz default null, p_after_id text default null)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare result jsonb;
begin
  if not exists (select 1 from public.pipeline_services where name = 'recap' and enabled) then
    return jsonb_build_object('enabled', false, 'videos', '[]'::jsonb);
  end if;
  if (p_before is null) <> (p_after_id is null) or (p_after_id is not null and p_after_id !~ '^[A-Za-z0-9_-]{11}$') then
    raise exception 'Invalid pipeline card cursor' using errcode = 'PT400';
  end if;
  with page as materialized (
    select v.*, f.source_id, recap_internal.pipeline_update_id(f.source_id, v.video_id) as update_id
    from public.reader_workspaces w
    cross join lateral recap_internal.pipeline_followed_channels(p_reader_id, w.state) f
    join public.pipeline_videos v on v.channel_id = f.channel_id
    where w.user_id = p_reader_id and v.published_at <= now()
      and (p_before is null or v.published_at < p_before or (v.published_at = p_before and v.video_id > p_after_id))
    order by v.published_at desc, v.video_id limit 12
  )
  select coalesce(jsonb_agg(jsonb_build_object('videoId', p.video_id, 'updateId', p.update_id, 'sourceId', p.source_id,
    'title', p.title, 'url', p.url, 'publishedAt', p.published_at,
    'short', case when p.is_short = true or t.status = 'short' then true when t.status = 'ready' then false else p.is_short end,
    'segments', case when p.is_short is distinct from true and t.status = 'ready' then t.segments end,
    'transcriptStatus', t.status,
    'takeaways', coalesce((select jsonb_agg(jsonb_build_object('text', x.text, 'startSeconds', x.start_seconds) order by x.sort_order)
      from recap_internal.pipeline_video_findings(p.video_id, now()) x), '[]'::jsonb),
    'keywords', coalesce((select jsonb_agg(k.name order by k.relevance desc nulls last, k.name)
      from recap_internal.pipeline_video_keywords(p.video_id, now()) k), '[]'::jsonb)) order by p.published_at desc, p.video_id), '[]'::jsonb)
  into result
  from page p left join public.pipeline_transcripts t on t.video_id = p.video_id;
  return jsonb_build_object('enabled', true, 'videos', result);
end;
$$;

-- Called only for a newly inserted daily claim. Lease retries keep the same
-- input. Existing withdrawal, generation, reset and cutoff guards still apply.
create function recap_internal.pipeline_freeze_daily_input() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare updated_sources jsonb; updates jsonb; omitted integer; mapped integer;
begin
  if new.state <> 'running' or not exists (select 1 from public.pipeline_services where name = 'recap' and enabled) then
    return new;
  end if;
  with channels as materialized (
    select f.*, c.last_checked_at, c.last_check_status
    from public.reader_workspaces w
    cross join lateral recap_internal.pipeline_followed_channels(new.reader_id, w.state) f
    join public.pipeline_channels c using(channel_id)
    where w.user_id = new.reader_id
  ), inventory as materialized (
    select v.*, c.source_id, c.source_name,
      recap_internal.pipeline_update_id(c.source_id, v.video_id) as update_id,
      coalesce(t.status = 'ready' and t.ready_at <= new.cutoff_at and v.is_short is distinct from true, false) as has_transcript
    from channels c join public.pipeline_videos v using(channel_id)
    left join public.pipeline_transcripts t on t.video_id = v.video_id and t.updated_at <= new.cutoff_at
    where v.discovered_at <= new.cutoff_at and v.published_at < new.cutoff_at
      and (c.show_shorts or (t.status is distinct from 'short' and v.is_short is distinct from true and (v.is_short = false or t.status = 'ready')))
      and (v.published_at >= new.period_start or v.discovered_at >= new.period_start
        or (v.is_short is distinct from true and exists (
          select 1 from public.pipeline_verdicts check_row where check_row.video_id = v.video_id and check_row.item_type = 'takeaway'
            and greatest(check_row.created_at, check_row.owner_decided_at, t.ready_at) >= new.period_start))
        or exists (select 1 from public.daily_briefing_jobs prior_job where prior_job.reader_id = new.reader_id
          and prior_job.generation = new.generation and prior_job.state = 'failed'
          and prior_job.input->'updates' @> jsonb_build_array(jsonb_build_object('updateId', recap_internal.pipeline_update_id(c.source_id, v.video_id)))))
    order by v.published_at desc, v.video_id limit 2001
  ), v2_updates as (
    select jsonb_build_object('updateId', i.update_id, 'sourceId', i.source_id, 'sourceName', i.source_name,
      'title', i.title, 'url', i.url, 'publishedAt', i.published_at, 'lateArrival', i.published_at < new.period_start,
      'state', case when f.points is not null then 'available' when i.has_transcript then 'awaiting_review' else 'content_missing' end,
      'topics', coalesce((select jsonb_agg(k.name order by k.kind <> 'topic', k.relevance desc nulls last, k.name)
        from recap_internal.pipeline_video_keywords(i.video_id, new.cutoff_at) k), '[]'::jsonb),
      'findings', coalesce(f.points, '[]'::jsonb)) as item
    from inventory i
    cross join lateral (
      select jsonb_agg(jsonb_build_object('text', btrim(x.text), 'citation', jsonb_build_object(
        'updateId', i.update_id, 'sourceId', i.source_id, 'sourceName', i.source_name,
        'title', i.title, 'url', i.url, 'publishedAt', i.published_at, 'lateArrival', i.published_at < new.period_start,
        'contentHash', x.content_hash, 'evidenceQuote', x.quote, 'findingKey', key.value,
        'pipelineV2', jsonb_build_object('videoId', i.video_id, 'itemId', x.id::text, 'version', x.version,
          'checkerVersion', x.checker_version, 'segmentFrom', x.segment_from, 'segmentTo', x.segment_to))) order by x.sort_order) as points
      from recap_internal.pipeline_video_findings(i.video_id, new.cutoff_at) x
      cross join lateral (select encode(sha256(convert_to('pipeline-v2' || chr(10) || i.video_id || chr(10)
        || x.content_hash || chr(10) || btrim(x.text), 'UTF8')), 'hex') as value) key
      where (i.published_at >= new.period_start or i.discovered_at >= new.period_start or x.available_at >= new.period_start
        or exists (select 1 from public.daily_briefing_jobs prior_job where prior_job.reader_id = new.reader_id
          and prior_job.generation = new.generation and prior_job.state = 'failed'
          and prior_job.input->'updates' @> jsonb_build_array(jsonb_build_object('updateId', i.update_id))))
        and not exists (select 1 from public.daily_briefing_consumed_findings used
          where used.reader_id = new.reader_id and used.finding_key = key.value)
    ) f
    where i.published_at >= new.period_start or i.discovered_at >= new.period_start or f.points is not null
  ), combined as (
    select item from v2_updates
    union all
    select u.value from jsonb_array_elements(new.input->'updates') u
    where not exists (select 1 from channels c where c.source_id = u.value->>'sourceId')
  ), bounded as (
    select item, row_number() over sorted as ordinal,
      sum(octet_length(item::text) + 2) over sorted as bytes
    from combined window sorted as (order by (item->>'publishedAt')::timestamptz desc, item->>'updateId' rows unbounded preceding)
  )
  select
    (select coalesce(jsonb_agg(case when c.source_id is null then s.value else s.value || jsonb_build_object(
      'checkedAt', case when c.last_checked_at <= new.cutoff_at then c.last_checked_at end,
      'state', case when c.last_checked_at between new.cutoff_at - interval '6 hours' and new.cutoff_at
        then case when c.last_check_status = 'error' then 'failed' else 'partial' end else 'unknown' end,
      'reason', 'pipeline_v2_feed_completeness_unverified') end order by s.ordinality), '[]'::jsonb)
     from jsonb_array_elements(new.input->'sources') with ordinality s left join channels c on c.source_id = s.value->>'sourceId'),
    coalesce(jsonb_agg(item order by ordinal) filter (where ordinal <= 2000 and bytes <= 1500000), '[]'::jsonb),
    count(*) filter (where ordinal > 2000 or bytes > 1500000)::integer
    + case when (select count(*) from inventory) > 2000 then 1 else 0 end,
    (select count(*) from channels)
  into updated_sources, updates, omitted, mapped from bounded;
  if mapped = 0 then return new; end if;
  new.input := new.input || jsonb_build_object('pipeline', 'v2', 'sources', updated_sources, 'updates', updates,
    'omittedUpdates', (new.input->>'omittedUpdates')::integer + omitted);
  return new;
end;
$$;

create trigger pipeline_freeze_daily_input before insert on public.daily_briefing_jobs
for each row execute function recap_internal.pipeline_freeze_daily_input();

create function recap_internal.pipeline_verify_daily_finding(p_cutoff timestamptz, p_finding jsonb)
returns boolean language sql stable security invoker set search_path = '' as $$
  select exists (
    select 1 from recap_internal.pipeline_video_findings(p_finding#>>'{citation,pipelineV2,videoId}', p_cutoff) x
    where x.id::text = p_finding#>>'{citation,pipelineV2,itemId}'
      and x.version = p_finding#>>'{citation,pipelineV2,version}'
      and x.checker_version = p_finding#>>'{citation,pipelineV2,checkerVersion}'
      and x.segment_from::text = p_finding#>>'{citation,pipelineV2,segmentFrom}'
      and x.segment_to::text = p_finding#>>'{citation,pipelineV2,segmentTo}'
      and x.content_hash = p_finding#>>'{citation,contentHash}'
      and x.quote = p_finding#>>'{citation,evidenceQuote}' and btrim(x.text) = p_finding->>'text'
  );
$$;

-- Keep the existing snapshot validation and transaction. Only v2 citations
-- use the new source check. Already-claimed legacy jobs use their old proof.
create or replace function public.finish_daily_briefing(p_job_id uuid,p_lease_token uuid,p_status text,p_snapshot jsonb,p_finding_keys jsonb)
returns uuid language plpgsql security invoker set search_path=''as $$
declare j public.daily_briefing_jobs;s public.daily_briefing_schedules;w public.reader_workspaces;b uuid;
 topic jsonb;point jsonb;citation jsonb;item jsonb;update_row jsonb;finding jsonb;expected_keys jsonb;seen_keys text[]:='{}';h text;a public.reader_source_updates;
begin
 if p_job_id is null or p_lease_token is null or p_status is null or p_status not in('ready','partial','quiet','awaiting_review')
  or jsonb_typeof(p_snapshot)is distinct from'object'or octet_length(p_snapshot::text)>2000000
  or jsonb_typeof(p_finding_keys)is distinct from'array'or jsonb_array_length(p_finding_keys)>60000 then raise exception'Invalid daily snapshot'using errcode='PT400';end if;
 select*into j from public.daily_briefing_jobs where id=p_job_id;
 if j.id is null then raise exception'Daily job unavailable'using errcode='PT409';end if;
 select*into w from public.reader_workspaces where user_id=j.reader_id for key share;
 select*into s from public.daily_briefing_schedules where reader_id=j.reader_id for update;
 select*into j from public.daily_briefing_jobs where id=p_job_id for update;
 if w.user_id is null or s.reader_id is null or not s.enabled or j.generation<>s.generation or j.state<>'running'
  or j.lease_token is distinct from p_lease_token or j.lease_until<=clock_timestamp()
  or not exists(select 1 from public.daily_briefing_control where id and enabled)then raise exception'Daily claim changed'using errcode='PT409';end if;
 if p_snapshot->'version'is distinct from'1'::jsonb or p_snapshot->>'mode'is distinct from'approved_findings'or p_snapshot->>'languageMode'is distinct from'original_approved_wording'
  or p_snapshot->>'pipeline' is distinct from j.input->>'pipeline'
  or(p_snapshot->>'cutoffAt')::timestamptz is distinct from j.cutoff_at or(p_snapshot->>'periodStart')::timestamptz is distinct from j.period_start
  or(p_snapshot->>'localDate')::date is distinct from j.local_date
  or p_snapshot->>'timezone'is distinct from j.input#>>'{settings,timezone}'or p_snapshot->>'deliveryTime'is distinct from j.input#>>'{settings,deliveryTime}'
  or p_snapshot->>'recapLanguage'is distinct from j.input#>>'{settings,recapLanguage}'or p_snapshot->>'interfaceLanguage'is distinct from j.input#>>'{settings,interfaceLanguage}'
  or p_snapshot->'interests'is distinct from j.input#>'{settings,interests}'
  or jsonb_typeof(p_snapshot->'topics')is distinct from'array'or jsonb_array_length(p_snapshot->'topics')>5
  or jsonb_typeof(p_snapshot->'allUpdates')is distinct from'array'or jsonb_array_length(p_snapshot->'allUpdates')<>jsonb_array_length(j.input->'updates')then raise exception'Daily snapshot evidence changed'using errcode='PT409';end if;
 select coalesce(jsonb_agg(k order by k),'[]')into expected_keys from(
  select distinct f#>>'{citation,findingKey}'k from jsonb_array_elements(j.input->'updates')u cross join lateral jsonb_array_elements(u->'findings')f
 )keys;
 if jsonb_array_length(p_finding_keys)<>jsonb_array_length(expected_keys)or not(p_finding_keys@>expected_keys and expected_keys@>p_finding_keys)then raise exception'Daily finding identity changed'using errcode='PT409';end if;
 -- Serialize v2 publication with active-version changes and owner decisions.
 if j.input->>'pipeline' = 'v2' then
  perform 1 from public.pipeline_services where name in ('takeaways', 'checker') order by name for share;
  perform 1 from public.pipeline_transcripts t where exists (
   select 1 from jsonb_array_elements(j.input->'updates') u cross join lateral jsonb_array_elements(u->'findings') f
   where t.video_id = f#>>'{citation,pipelineV2,videoId}') order by t.video_id for share;
  perform 1 from public.pipeline_takeaways t where exists (
   select 1 from jsonb_array_elements(j.input->'updates') u cross join lateral jsonb_array_elements(u->'findings') f
   where t.id::text = f#>>'{citation,pipelineV2,itemId}') order by t.id for share;
  perform 1 from public.pipeline_verdicts v where v.item_type='takeaway' and exists (
   select 1 from jsonb_array_elements(j.input->'updates') u cross join lateral jsonb_array_elements(u->'findings') f
   where v.item_id::text=f#>>'{citation,pipelineV2,itemId}' and v.checker_version=f#>>'{citation,pipelineV2,checkerVersion}')
   order by v.item_id,v.checker_version for share;
 end if;
 -- Recheck every frozen approved finding against current exact source and its
 -- retained human decision; a stale/rejected source cannot be published.
 for update_row in select value from jsonb_array_elements(j.input->'updates')loop
  for finding in select value from jsonb_array_elements(update_row->'findings')loop
   citation:=finding->'citation';
   if j.input->>'pipeline'='v2' and citation ? 'pipelineV2' then
    if not recap_internal.pipeline_verify_daily_finding(j.cutoff_at,finding) then
     raise exception'Published v2 daily source changed'using errcode='PT409';end if;
    continue;
   end if;
   select*into a from public.reader_source_updates where user_id=j.reader_id and id=citation->>'updateId'and source_id=citation->>'sourceId'for share;
   h:=encode(sha256(convert_to(a.record->>'content','UTF8')),'hex');
   if a.id is null or h is distinct from citation->>'contentHash'or strpos(a.record->>'content',citation->>'evidenceQuote')=0
    or not exists(select 1 from public.admin_analysis_reviews r where r.id=(citation->>'reviewId')::uuid and r.user_id=j.reader_id and r.update_id=a.id and r.source_id=a.source_id
     and r.status='approved'and r.kind='recap'and r.content_hash=h and exists(select 1 from jsonb_array_elements(r.resolved->'highlights')p where btrim(p->>'text')=finding->>'text'and p->>'evidenceQuote'=citation->>'evidenceQuote'))then
    raise exception'Approved daily source changed'using errcode='PT409';end if;
  end loop;
 end loop;
 for topic in select value from jsonb_array_elements(p_snapshot->'topics')loop
  if jsonb_typeof(topic->'title')is distinct from'string'or length(topic->>'title')not between 1 and 200
   or jsonb_typeof(topic->'points')is distinct from'array'or jsonb_array_length(topic->'points')not between 1 and 6 then raise exception'Invalid daily topic'using errcode='PT400';end if;
  for point in select value from jsonb_array_elements(topic->'points')loop
   if jsonb_typeof(point->'citations')is distinct from'array'or jsonb_array_length(point->'citations')not between 1 and 2000 then raise exception'Invalid daily citations'using errcode='PT400';end if;
   for citation in select value from jsonb_array_elements(point->'citations')loop
    if not exists(select 1 from jsonb_array_elements(j.input->'updates')u cross join lateral jsonb_array_elements(u->'findings')f
     where f->>'text'=point->>'text'and f->'citation'=citation)then raise exception'Unapproved daily wording or citation'using errcode='PT409';end if;
    seen_keys:=array_append(seen_keys,citation->>'findingKey');
   end loop;
  end loop;
 end loop;
 if p_snapshot#>'{coverage,sources}'is distinct from j.input->'sources'
  or p_snapshot#>'{coverage,followedSources}'is distinct from to_jsonb(jsonb_array_length(j.input->'sources'))
  or p_snapshot#>'{coverage,checkedSources}'is distinct from to_jsonb((select count(*)from jsonb_array_elements(j.input->'sources')x where x->>'state'='checked'))
  or p_snapshot#>'{coverage,availableUpdates}'is distinct from to_jsonb(jsonb_array_length(j.input->'updates'))
  or p_snapshot#>'{coverage,pendingReviewUpdates}'is distinct from to_jsonb((select count(*)from jsonb_array_elements(j.input->'updates')x where x->>'state'='awaiting_review'))
  or p_snapshot#>'{coverage,missingContentUpdates}'is distinct from to_jsonb((select count(*)from jsonb_array_elements(j.input->'updates')x where x->>'state'='content_missing'))
  or p_snapshot#>'{coverage,omittedUpdates}'is distinct from j.input->'omittedUpdates'then raise exception'Daily coverage changed'using errcode='PT409';end if;
 for item in select value from jsonb_array_elements(p_snapshot->'allUpdates')loop
  if not exists(select 1 from jsonb_array_elements(j.input->'updates')u where(item-'state')=(u-array['topics','findings','state'])
   and(item->>'state'=u->>'state'or(item->>'state'='included'and u->>'state'='available'and exists(
    select 1 from jsonb_array_elements(u->'findings')f where f#>>'{citation,findingKey}'=any(seen_keys)))))then
   raise exception'Daily update inventory changed'using errcode='PT409';end if;
 end loop;
 if(p_status in('ready','partial')and cardinality(seen_keys)=0)or(p_status in('quiet','awaiting_review')and cardinality(seen_keys)>0)then raise exception'Daily readiness does not match findings'using errcode='PT400';end if;
 insert into public.daily_briefings(id,reader_id,local_date,period_start,cutoff_at,status,snapshot,workspace_revision,generation,published_at)
  values(j.id,j.reader_id,j.local_date,j.period_start,j.cutoff_at,p_status,p_snapshot,j.workspace_revision,j.generation,case when p_status<>'awaiting_review'then clock_timestamp()end)returning id into b;
 insert into public.daily_briefing_consumed_findings(reader_id,finding_key,briefing_id)select j.reader_id,value#>>'{}',b from jsonb_array_elements(expected_keys)on conflict do nothing;
 update public.daily_briefing_jobs set state='finished',lease_token=null,lease_until=null where id=j.id;
 update public.daily_briefing_schedules set last_cutoff_at=j.cutoff_at,last_local_date=j.local_date where reader_id=j.reader_id;
 return b;
end;$$;

revoke all on function public.pipeline_reader_cards(text, timestamptz, text) from public, anon, authenticated;
grant execute on function public.pipeline_reader_cards(text, timestamptz, text) to service_role;
revoke all on function recap_internal.pipeline_followed_channels(text, jsonb),
  recap_internal.pipeline_video_findings(text, timestamptz), recap_internal.pipeline_video_keywords(text, timestamptz),
  recap_internal.pipeline_update_id(text, text), recap_internal.pipeline_freeze_daily_input(),
  recap_internal.pipeline_verify_daily_finding(timestamptz, jsonb) from public, anon, authenticated;
grant execute on function recap_internal.pipeline_followed_channels(text, jsonb),
  recap_internal.pipeline_video_findings(text, timestamptz), recap_internal.pipeline_video_keywords(text, timestamptz),
  recap_internal.pipeline_update_id(text, text), recap_internal.pipeline_freeze_daily_input(),
  recap_internal.pipeline_verify_daily_finding(timestamptz, jsonb) to service_role;

commit;

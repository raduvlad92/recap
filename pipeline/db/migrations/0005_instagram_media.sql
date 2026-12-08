begin;

alter table public.pipeline_social_runs add column media_replayed_at timestamptz;
alter table public.pipeline_transcripts add column instagram_evidence boolean not null default false;
alter table public.pipeline_videos
  add column instagram_media jsonb,
  drop constraint pipeline_videos_source_identity,
  add constraint pipeline_videos_source_identity check (
    (video_id ~ '^[A-Za-z0-9_-]{11}$' and url ~ '^https://www\.youtube\.com/(watch\?v=|shorts/)[A-Za-z0-9_-]{11}$'
      and post_text is null and instagram_media is null) or
    (video_id ~ '^instagram:[A-Za-z0-9_-]{1,32}$' and channel_id like 'instagram:%'
      and url ~ '^https://www\.instagram\.com/(p|reel|tv)/[A-Za-z0-9_-]{1,32}/$' and post_text is not null and length(post_text) <= 5000
      and (length(post_text) > 0 or instagram_media is not null) and is_short is not true) or
    (video_id ~ '^linkedin:[0-9]{10,25}$' and channel_id like 'linkedin:%'
      and url ~ '^https://www\.linkedin\.com/feed/update/urn:li:activity:[0-9]{10,25}/$' and post_text is not null
      and length(post_text) between 1 and 5000 and instagram_media is null and is_short is not true)
  ),
  add constraint pipeline_videos_instagram_media_check check (instagram_media is null or (
    jsonb_typeof(instagram_media) = 'object' and instagram_media->>'kind' in ('video', 'carousel', 'image', 'unknown')
    and jsonb_typeof(instagram_media->'assets') = 'array' and jsonb_typeof(instagram_media->'complete') = 'boolean'
  ) is true);

-- Keep the Instagram poster's caption in pipeline_videos. A previous caption
-- transcript can be superseded once, only when source media is available.
create or replace function public.pipeline_claim_transcripts(p_video_ids text[], p_now timestamptz default now())
returns setof text language plpgsql security invoker set search_path = '' as $$
begin
  return query
  with candidates as (
    select v.video_id from public.pipeline_videos v
    where v.video_id = any(p_video_ids) and v.is_short is not true
      and (v.video_id not like 'instagram:%' or v.instagram_media->'complete' = 'true'::jsonb)
  ), inserted as (
    insert into public.pipeline_transcripts (video_id, status, attempts, requested_at, updated_at)
    select c.video_id, 'requested', 1, p_now, p_now from candidates c
    on conflict (video_id) do nothing
    returning video_id
  ), retried as (
    update public.pipeline_transcripts t
       set status = 'requested', attempts = t.attempts + 1, requested_at = p_now, updated_at = p_now,
           error = null, next_attempt_at = null, run_id = null
     where t.video_id in (select c.video_id from candidates c) and (
       (t.status in ('failed', 'no_captions') and t.next_attempt_at <= p_now) or
       (t.video_id like 'instagram:%' and t.status = 'ready' and not t.instagram_evidence))
     returning t.video_id
  )
  select i.video_id from inserted i union all select r.video_id from retried r;
end $$;

create function public.pipeline_source_version(version text, video_id text) returns text
language sql immutable strict security invoker set search_path = '' as $$
  select case when video_id like 'instagram:%' then version || ':ig1' else version end;
$$;
revoke all on function public.pipeline_source_version(text, text) from public, anon, authenticated;
grant execute on function public.pipeline_source_version(text, text) to service_role;

create or replace function public.pipeline_pending_analysis(p_service text, p_version text, p_limit integer default 20,
  p_now timestamptz default now())
returns setof text language sql stable security invoker set search_path = '' as $$
  select t.video_id from public.pipeline_transcripts t
  left join public.pipeline_analysis_runs r
    on r.service = p_service and r.video_id = t.video_id and r.version = public.pipeline_source_version(p_version, t.video_id)
  where t.status = 'ready' and (t.video_id not like 'instagram:%' or t.instagram_evidence)
    and (r.video_id is null
      or (r.status = 'failed' and r.attempts < 5 and r.next_attempt_at is not null and r.next_attempt_at <= p_now)
      or (r.status = 'running' and r.lease_until < p_now and r.attempts < 5))
  order by t.ready_at desc
  limit least(greatest(p_limit, 1), 100);
$$;

create or replace function public.pipeline_pending_checks(p_checker_version text, p_limit integer default 20,
  p_now timestamptz default now())
returns table(video_id text, kind text, version text) language sql stable security invoker set search_path = '' as $$
  select d.video_id, d.service, d.version from public.pipeline_analysis_runs d
  left join public.pipeline_analysis_runs c
    on c.service = 'checker' and c.video_id = d.video_id
   and c.version = p_checker_version || ':' || d.service || ':' || d.version
  where d.service in ('takeaways', 'keywords') and d.status = 'done'
    and (d.video_id not like 'instagram:%' or d.version like '%:ig1')
    and (c.video_id is null
      or (c.status = 'failed' and c.attempts < 5 and c.next_attempt_at is not null and c.next_attempt_at <= p_now)
      or (c.status = 'running' and c.lease_until < p_now and c.attempts < 5))
  order by d.finished_at desc nulls last
  limit least(greatest(p_limit, 1), 100);
$$;

-- Only verdicts on the active source version can drive reader and owner states.
create view public.pipeline_current_verdicts with (security_invoker = true) as
with active_drafts as (
  select 'takeaway'::text as item_type, t.id, t.video_id
  from public.pipeline_takeaways t join public.pipeline_services s on s.name = 'takeaways'
    and t.version = public.pipeline_source_version(coalesce(s.settings->>'activeVersion', s.settings->>'version'), t.video_id)
  union all
  select 'keyword', k.id, k.video_id
  from public.pipeline_keywords k join public.pipeline_services s on s.name = 'keywords'
    and k.version = public.pipeline_source_version(coalesce(s.settings->>'activeVersion', s.settings->>'version'), k.video_id)
)
select v.*, v.xmin::text as revision from public.pipeline_verdicts v
join active_drafts d on v.item_type = d.item_type and v.item_id = d.id and v.video_id = d.video_id
join public.pipeline_services s on s.name = 'checker' and v.checker_version = coalesce(s.settings->>'activeVersion', s.settings->>'version');
revoke all on public.pipeline_current_verdicts from public, anon, authenticated;
grant select on public.pipeline_current_verdicts to service_role;

create or replace view public.pipeline_published_takeaways with (security_invoker = true) as
select t.id, t.video_id, t.version, t.position, t.text, t.segment_from, t.segment_to, t.quote, t.start_seconds,
       v.verdict, v.confidence, v.checker_version
from public.pipeline_takeaways t join public.pipeline_current_verdicts v on v.item_type = 'takeaway' and v.item_id = t.id
where (v.verdict = 'pass' and v.owner_decision is distinct from 'reject')
   or (v.verdict = 'borderline' and v.owner_decision = 'approve');

create or replace view public.pipeline_published_keywords with (security_invoker = true) as
select k.id, k.video_id, k.version, k.name, k.kind, k.relevance, k.segments,
       v.verdict, v.confidence, v.checker_version
from public.pipeline_keywords k join public.pipeline_current_verdicts v on v.item_type = 'keyword' and v.item_id = k.id
where (v.verdict = 'pass' and v.owner_decision is distinct from 'reject')
   or (v.verdict = 'borderline' and v.owner_decision = 'approve');

create or replace view public.pipeline_owner_review_queue with (security_invoker = true) as
with drafts as (
  select 'takeaway'::text as item_type, id, text as item,
         array(select generate_series(segment_from, segment_to)) as segment_ids
  from public.pipeline_takeaways
  union all
  select 'keyword', id, name, segments from public.pipeline_keywords
)
select v.item_type, v.item_id::text as item_id, v.checker_version, v.revision,
       v.confidence, v.created_at, d.item, video.title as video_title, video.url as video_url,
       d.segment_ids,
       array(
         select t.segments->(segment.i - 1)
         from unnest(d.segment_ids) with ordinality segment(i, position)
         where segment.i > 0 and t.segments->(segment.i - 1)->'i' = to_jsonb(segment.i)
           and jsonb_typeof(t.segments->(segment.i - 1)->'start') = 'number'
           and jsonb_typeof(t.segments->(segment.i - 1)->'text') = 'string'
           and length(t.segments->(segment.i - 1)->>'text') > 0
         order by segment.position
       ) as cited_segments, v.reasons
from public.pipeline_current_verdicts v
join drafts d on v.item_type = d.item_type and v.item_id = d.id
join public.pipeline_videos video on video.video_id = v.video_id
left join public.pipeline_transcripts t on t.video_id = v.video_id and t.status = 'ready'
where v.verdict = 'borderline' and v.owner_decision is null;

commit;

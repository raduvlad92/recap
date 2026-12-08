begin;

alter table public.pipeline_services drop constraint pipeline_services_name_check,
  add constraint pipeline_services_name_check check (name in ('discovery','transcripts','takeaways','keywords','checker','recap','guides'));
alter table public.pipeline_analysis_runs drop constraint pipeline_analysis_runs_service_check,
  add constraint pipeline_analysis_runs_service_check check (service in ('takeaways','keywords','checker','guides'));

insert into public.pipeline_services (name, enabled, monthly_budget_usd, settings)
values ('guides', true, 0.75, '{"version":"g1"}');

create table public.pipeline_guides (
  video_id text not null references public.pipeline_videos(video_id) on delete cascade,
  version text not null,
  status text not null check (status in ('complete', 'incomplete', 'none')),
  steps jsonb not null default '[]' check (jsonb_typeof(steps) = 'array'),
  check ((status = 'complete') = (jsonb_array_length(steps) > 0)),
  primary key (video_id, version)
);
alter table public.pipeline_guides enable row level security;

-- A result belongs to one exact revision of the imported evidence. A changed
-- Instagram caption or replaced transcript schedules a new check.
create view public.pipeline_guide_sources with (security_invoker = true) as
select t.video_id, v.title, t.segments, t.ready_at,
       case when t.video_id like 'instagram:%' then v.post_text end as caption,
       coalesce(s.settings->>'version', 'g1') || ':' || t.text_sha256 ||
         case when t.video_id like 'instagram:%' then ':' || md5(coalesce(v.post_text, '')) else '' end as version
from public.pipeline_transcripts t
join public.pipeline_videos v using (video_id)
join public.pipeline_channels c on c.channel_id = v.channel_id and c.enabled
join public.pipeline_services s on s.name = 'guides'
where t.status = 'ready' and (t.video_id not like 'instagram:%' or t.instagram_evidence);

create function public.pipeline_pending_guides(p_now timestamptz)
returns table(video_id text) language sql stable security invoker set search_path = '' as $$
  select t.video_id from public.pipeline_guide_sources t
  left join public.pipeline_analysis_runs r on r.service = 'guides' and r.video_id = t.video_id and r.version = t.version
  where r.video_id is null or (r.attempts < 5 and (
    (r.status = 'failed' and r.next_attempt_at <= p_now) or
    (r.status = 'running' and r.lease_until < p_now)
  ))
  order by t.ready_at desc, t.video_id
  limit 3;
$$;

create view public.pipeline_published_guides with (security_invoker = true) as
select g.video_id, g.status, g.steps from public.pipeline_guides g
join public.pipeline_guide_sources t using (video_id, version)
join public.pipeline_analysis_runs r using (video_id, version)
where r.service = 'guides' and r.status = 'done' and g.status in ('complete', 'incomplete');

revoke all on public.pipeline_guides, public.pipeline_guide_sources, public.pipeline_published_guides from public, anon, authenticated;
grant select, insert, update on public.pipeline_guides to service_role;
grant select on public.pipeline_guide_sources, public.pipeline_published_guides to service_role;
revoke all on function public.pipeline_pending_guides(timestamptz) from public, anon, authenticated;
grant execute on function public.pipeline_pending_guides(timestamptz) to service_role;

commit;

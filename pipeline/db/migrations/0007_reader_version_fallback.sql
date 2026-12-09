begin;

-- The draft version readers see for one video. It is the service's activeVersion when that
-- video has a finished run for it; otherwise the first of settings.fallbackVersions that it
-- has. A new prompt or model can then go live for new videos without re-drafting (and paying
-- to re-check) every older video. With no fallbackVersions this is exactly activeVersion.
create function public.pipeline_reader_version(p_service text, p_video_id text) returns text
language sql stable set search_path = '' as $$
  with settings as (
    select s.settings from public.pipeline_services s where s.name = p_service
  ), candidates as (
    select public.pipeline_source_version(c.version, p_video_id) as version, c.n
    from settings, lateral (
      select coalesce(settings.settings->>'activeVersion', settings.settings->>'version') as version, 0::bigint as n
      union all
      select f.version, f.n from jsonb_array_elements_text(
        case when jsonb_typeof(settings.settings->'fallbackVersions') = 'array' then settings.settings->'fallbackVersions' else '[]'::jsonb end
      ) with ordinality f(version, n)
    ) c
    where c.version is not null
  )
  select coalesce(
    (select c.version from candidates c
     where exists (select 1 from public.pipeline_analysis_runs r
                   where r.service = p_service and r.video_id = p_video_id and r.version = c.version and r.status = 'done')
     order by c.n limit 1),
    (select c.version from candidates c order by c.n limit 1));
$$;
revoke all on function public.pipeline_reader_version(text, text) from public, anon, authenticated;
grant execute on function public.pipeline_reader_version(text, text) to service_role;

-- Same columns as before; only the draft version per video changes.
create or replace view public.pipeline_current_verdicts with (security_invoker = true) as
with active_drafts as (
  select 'takeaway'::text as item_type, t.id, t.video_id
  from public.pipeline_takeaways t
  where t.version = public.pipeline_reader_version('takeaways', t.video_id)
  union all
  select 'keyword', k.id, k.video_id
  from public.pipeline_keywords k
  where k.version = public.pipeline_reader_version('keywords', k.video_id)
)
select v.*, v.xmin::text as revision from public.pipeline_verdicts v
join active_drafts d on v.item_type = d.item_type and v.item_id = d.id and v.video_id = d.video_id
join public.pipeline_services s on s.name = 'checker' and v.checker_version = coalesce(s.settings->>'activeVersion', s.settings->>'version');

commit;

-- Rehearsal checks for 0007_reader_version_fallback.sql: a new takeaways version goes live for
-- videos that have it, older videos keep their earlier version, and nothing else changes.
\set ON_ERROR_STOP on
set role service_role;

insert into public.pipeline_videos (video_id, channel_id, title, url, published_at, is_short) values
  ('fbfbfbfbfb1', 'UCeeFfhMcJa1kjtfZAGskOCA', 'Older video', 'https://www.youtube.com/watch?v=fbfbfbfbfb1', now(), false),
  ('fbfbfbfbfb2', 'UCeeFfhMcJa1kjtfZAGskOCA', 'Newer video', 'https://www.youtube.com/watch?v=fbfbfbfbfb2', now(), false);
insert into public.pipeline_analysis_runs (service, video_id, version, status, finished_at) values
  ('takeaways', 'fbfbfbfbfb1', 'rv2', 'done', now()),
  ('takeaways', 'fbfbfbfbfb1', 'rv3', 'skipped', now()),
  ('takeaways', 'fbfbfbfbfb2', 'rv2', 'done', now()),
  ('takeaways', 'fbfbfbfbfb2', 'rv3', 'done', now());
insert into public.pipeline_takeaways (video_id, version, position, text, segment_from, segment_to, quote) values
  ('fbfbfbfbfb1', 'rv2', 1, 'Older video, earlier version.', 1, 1, 'q'),
  ('fbfbfbfbfb2', 'rv2', 1, 'Newer video, earlier version.', 1, 1, 'q'),
  ('fbfbfbfbfb2', 'rv3', 1, 'Newer video, new version.', 1, 1, 'q');
update public.pipeline_services set settings = settings || '{"activeVersion":"rvc"}' where name = 'checker';
insert into public.pipeline_verdicts (item_type, item_id, video_id, checker_version, verdict, confidence)
  select 'takeaway', id, video_id, 'rvc', 'pass', 0.9 from public.pipeline_takeaways where version in ('rv2', 'rv3');

do $$ declare saved jsonb; begin
  select settings into saved from public.pipeline_services where name = 'takeaways';

  update public.pipeline_services set settings = (settings || '{"activeVersion":"rv3"}'::jsonb) - 'fallbackVersions' where name = 'takeaways';
  assert public.pipeline_reader_version('takeaways', 'fbfbfbfbfb1') = 'rv3', 'without fallbacks the active version is used as before';
  assert (select array_agg(text order by text) from public.pipeline_published_takeaways where video_id like 'fbfbfbfbfb%')
    = array['Newer video, new version.'], 'without fallbacks only the active version is published';

  update public.pipeline_services set settings = settings || '{"activeVersion":"rv3","fallbackVersions":["rv2"]}' where name = 'takeaways';
  assert public.pipeline_reader_version('takeaways', 'fbfbfbfbfb1') = 'rv2', 'a skipped new version falls back';
  assert public.pipeline_reader_version('takeaways', 'fbfbfbfbfb2') = 'rv3', 'a finished new version wins';
  assert public.pipeline_reader_version('takeaways', 'instagram:fbfb') = 'rv3:ig1', 'social versions keep their suffix';
  assert (select array_agg(text order by text) from public.pipeline_published_takeaways where video_id like 'fbfbfbfbfb%')
    = array['Newer video, new version.', 'Older video, earlier version.'], 'one version per video is published';

  update public.pipeline_services set settings = settings || '{"fallbackVersions":"rv2"}' where name = 'takeaways';
  assert public.pipeline_reader_version('takeaways', 'fbfbfbfbfb1') = 'rv3', 'a malformed fallback list is ignored';

  update public.pipeline_services set settings = saved where name = 'takeaways';
end $$;

reset role;
set role authenticated;
do $$ begin
  begin perform public.pipeline_reader_version('takeaways', 'x'); raise exception 'authenticated called pipeline_reader_version';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

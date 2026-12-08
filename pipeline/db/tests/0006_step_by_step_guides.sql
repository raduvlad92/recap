begin;

insert into public.pipeline_channels (channel_id) values ('UCgggggggggggggggggggggg');
insert into public.pipeline_videos (video_id, channel_id, title, url, published_at)
values ('guide000001', 'UCgggggggggggggggggggggg', 'A guide', 'https://www.youtube.com/watch?v=guide000001', now());
insert into public.pipeline_transcripts (video_id, status, segments, segment_count, text_sha256, ready_at)
values ('guide000001', 'ready', '[{"i":1,"start":5,"text":"Unplug the lamp."}]', 1, repeat('a',64), now());

set local role service_role;
do $$
declare k text := 'g1:' || repeat('a',64);
begin
  assert (select enabled and monthly_budget_usd = 0.75 from public.pipeline_services where name = 'guides'), 'guide budget is configured';
  assert exists (select 1 from public.pipeline_pending_guides(now()) where video_id = 'guide000001'), 'existing import is eligible';
  assert public.pipeline_claim_analysis('guides', 'guide000001', k), 'new source revision is claimed once';
  assert not public.pipeline_claim_analysis('guides', 'guide000001', k), 'concurrent claim is rejected';
  insert into public.pipeline_guides (video_id, version, status, steps)
    values ('guide000001', k, 'complete', '[{"text":"Unplug the lamp.","startSeconds":5}]');
  assert not exists (select 1 from public.pipeline_published_guides where video_id = 'guide000001'), 'running result is private';
  update public.pipeline_analysis_runs set status = 'done' where video_id = 'guide000001' and version = k and service = 'guides';
  assert exists (select 1 from public.pipeline_published_guides where video_id = 'guide000001' and status = 'complete'), 'checked guide is published';
  update public.pipeline_transcripts set text_sha256 = repeat('b', 64) where video_id = 'guide000001';
  assert not exists (select 1 from public.pipeline_published_guides where video_id = 'guide000001'), 'stale guide disappears';
  assert exists (select 1 from public.pipeline_pending_guides(now()) where video_id = 'guide000001'), 'new evidence is eligible';
end $$;
reset role;

do $$
begin
  assert not has_table_privilege('anon', 'public.pipeline_published_guides', 'SELECT'), 'guide view stays private';
  assert not has_table_privilege('authenticated', 'public.pipeline_guides', 'SELECT'), 'guide table stays private';
end $$;
rollback;

begin;
set local role service_role;
insert into public.pipeline_channels (channel_id, platform) values ('instagram:studio', 'instagram'), ('linkedin:company:studio', 'linkedin');
insert into public.pipeline_videos (video_id, channel_id, title, url, published_at, post_text) values
  ('instagram:Example', 'instagram:studio', 'Exhibit', 'https://www.instagram.com/reel/Example/', now(), 'The exhibit opens on Friday.'),
  ('linkedin:7412345678901234567', 'linkedin:company:studio', 'Exhibit', 'https://www.linkedin.com/feed/update/urn:li:activity:7412345678901234567/', now(), 'The exhibit opens on Friday.');
insert into public.pipeline_transcripts (video_id, status, segments, segment_count, text_sha256, ready_at) values
  ('linkedin:7412345678901234567', 'ready', '[{"i":1,"start":0,"text":"The exhibit opens on Friday."}]', 1, repeat('a',64), now());
insert into public.pipeline_social_runs (platform, check_date, channel_ids, since_at, started_at, max_charge_usd)
values ('instagram', current_date, array['instagram:studio'], now() - interval '2 days', now(), 0.009);
insert into public.pipeline_social_runs (platform, check_date, channel_ids, since_at, started_at, max_charge_usd)
values ('linkedin', current_date, array['linkedin:company:studio'], now() - interval '2 days', now(), 0.009) on conflict do nothing;
do $$ begin
  assert (select count(*) from public.pipeline_social_runs) = 1, 'overlapping starts must be ignored';
  assert exists (select 1 from public.pipeline_pending_analysis('takeaways','tk2') as id where id = 'linkedin:7412345678901234567'), 'post text reaches the existing sweeper';
  assert not has_table_privilege('anon','public.pipeline_social_runs','select');
  assert not has_table_privilege('authenticated','public.pipeline_social_runs','select');
  assert not has_column_privilege('anon','public.pipeline_videos','post_text','select');
  assert not has_column_privilege('authenticated','public.pipeline_videos','post_text','select');
end $$;
rollback;

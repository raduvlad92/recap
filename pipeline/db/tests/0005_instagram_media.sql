begin;
set local role service_role;
update public.pipeline_services set settings = settings || '{"activeVersion":"tk1"}' where name = 'takeaways';
update public.pipeline_services set settings = settings || '{"activeVersion":"ck1"}' where name = 'checker';
insert into public.pipeline_channels (channel_id, platform) values ('instagram:studio', 'instagram');
insert into public.pipeline_videos (video_id, channel_id, title, url, published_at, post_text, instagram_media) values
  ('instagram:Legacy', 'instagram:studio', 'An existing caption', 'https://www.instagram.com/p/Legacy/', now(), 'An existing caption', null),
  ('instagram:NoCaption', 'instagram:studio', 'Instagram video', 'https://www.instagram.com/reel/NoCaption/', now(), '',
    '{"kind":"video","assets":[{"type":"video","url":"https://video.cdninstagram.com/file.mp4"}],"complete":true}');
insert into public.pipeline_transcripts (video_id, status, segments, segment_count, text_sha256, ready_at) values
  ('instagram:Legacy', 'ready', '[{"i":1,"start":0,"text":"An existing caption"}]', 1, repeat('a',64), now());
insert into public.pipeline_takeaways (video_id, version, position, text, segment_from, segment_to, quote) values
  ('instagram:Legacy','tk1',1,'Caption-derived takeaway',1,1,'An existing caption');
insert into public.pipeline_verdicts (video_id, item_type, item_id, checker_version, verdict)
  select video_id, 'takeaway', id, 'ck1', 'pass' from public.pipeline_takeaways where video_id = 'instagram:Legacy';
do $$ begin
  assert not exists (select 1 from public.pipeline_pending_analysis('takeaways','tk1') as id where id = 'instagram:Legacy');
  assert not exists (select 1 from public.pipeline_published_takeaways where video_id = 'instagram:Legacy');
  assert not exists (select 1 from public.pipeline_claim_transcripts(array['instagram:Legacy']));
  assert (select count(*) from public.pipeline_claim_transcripts(array['instagram:NoCaption'])) = 1;
  assert (select count(*) from public.pipeline_claim_transcripts(array['instagram:NoCaption'])) = 0;
  assert not has_table_privilege('authenticated','public.pipeline_current_verdicts','select');
  assert not has_column_privilege('anon','public.pipeline_videos','instagram_media','select');
end $$;
update public.pipeline_videos set instagram_media = (select instagram_media from public.pipeline_videos where video_id = 'instagram:NoCaption') where video_id = 'instagram:Legacy';
do $$ begin
  assert (select count(*) from public.pipeline_claim_transcripts(array['instagram:Legacy'])) = 1;
  assert (select count(*) from public.pipeline_claim_transcripts(array['instagram:Legacy'])) = 0;
end $$;
update public.pipeline_transcripts set status = 'ready', instagram_evidence = true, segments = '[{"i":1,"start":4,"text":"Spoken: An exhibit opens Friday."}]'
  where video_id = 'instagram:Legacy';
insert into public.pipeline_takeaways (video_id, version, position, text, segment_from, segment_to, quote) values
  ('instagram:Legacy','tk1:ig1',1,'The exhibit opens Friday.',1,1,'Spoken: An exhibit opens Friday.');
insert into public.pipeline_verdicts (video_id, item_type, item_id, checker_version, verdict)
  select video_id, 'takeaway', id, 'ck1', 'pass' from public.pipeline_takeaways where video_id = 'instagram:Legacy' and version = 'tk1:ig1';
do $$ begin
  assert exists (select 1 from public.pipeline_pending_analysis('takeaways','tk1') as id where id = 'instagram:Legacy');
  assert (select count(*) from public.pipeline_takeaways where video_id = 'instagram:Legacy') = 2;
  assert (select version from public.pipeline_published_takeaways where video_id = 'instagram:Legacy') = 'tk1:ig1';
end $$;
rollback;

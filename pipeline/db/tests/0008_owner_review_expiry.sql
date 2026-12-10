-- Rehearsal checks for 0008_owner_review_expiry.sql: an item the checker expires leaves the
-- owner's queue, is never published, keeps its reason, and the owner can no longer decide it.
\set ON_ERROR_STOP on
set role service_role;

insert into public.pipeline_videos (video_id, channel_id, title, url, published_at, is_short) values
  ('exexexexex1', 'UCeeFfhMcJa1kjtfZAGskOCA', 'Expiry video', 'https://www.youtube.com/watch?v=exexexexex1', now(), false);
insert into public.pipeline_analysis_runs (service, video_id, version, status, finished_at) values
  ('takeaways', 'exexexexex1', 'ex1', 'done', now());
insert into public.pipeline_takeaways (video_id, version, position, text, segment_from, segment_to, quote) values
  ('exexexexex1', 'ex1', 1, 'Left undecided.', 1, 1, 'q'),
  ('exexexexex1', 'ex1', 2, 'Rejected by the owner.', 1, 1, 'q');

do $$ declare saved_takeaways jsonb; saved_checker jsonb; stage record; begin
  select settings into saved_takeaways from public.pipeline_services where name = 'takeaways';
  select settings into saved_checker from public.pipeline_services where name = 'checker';
  update public.pipeline_services set settings = '{"activeVersion":"ex1"}' where name = 'takeaways';
  update public.pipeline_services set settings = '{"activeVersion":"exc"}' where name = 'checker';
  insert into public.pipeline_verdicts (item_type, item_id, video_id, checker_version, verdict, confidence, reasons)
    select 'takeaway', id, video_id, 'exc', 'borderline', 0.3, '{"unclear"}' from public.pipeline_takeaways where version = 'ex1';
  assert (select count(*) from public.pipeline_owner_review_queue where video_title = 'Expiry video') = 2, 'both wait for the owner';

  -- What the checker sends: only undecided borderline items change.
  update public.pipeline_verdicts v set owner_decision = 'reject', owner_decided_at = now(), decision_reason = 'expired, low confidence'
  from public.pipeline_takeaways t
  where v.item_type = 'takeaway' and v.item_id = t.id and t.text = 'Left undecided.'
    and v.verdict = 'borderline' and v.owner_decision is null;

  assert (select count(*) from public.pipeline_owner_review_queue where video_title = 'Expiry video') = 1, 'the expired item left the queue';
  assert not exists (select 1 from public.pipeline_published_takeaways where video_id = 'exexexexex1'), 'nothing borderline is published';
  assert (select count(*) from public.pipeline_verdicts where decision_reason = 'expired, low confidence') = 1, 'the reason is kept';
  select * into strict stage from public.pipeline_owner_review_queue where video_title = 'Expiry video';
  assert public.pipeline_decide_owner_review('takeaway', stage.item_id::bigint, 'exc', stage.revision, 'reject'), 'the owner still decides items in time';
  assert (select decision_reason from public.pipeline_verdicts where item_type = 'takeaway' and item_id = stage.item_id::bigint and checker_version = 'exc') is null,
    'owner decisions carry no automatic reason';
  assert (select count(*) from public.pipeline_owner_review_queue where video_title = 'Expiry video') = 0, 'the queue is empty';

  begin
    insert into public.pipeline_verdicts (item_type, item_id, video_id, checker_version, verdict, decision_reason)
      values ('keyword', 999999999, 'exexexexex1', 'exc', 'borderline', 'expired, low confidence');
    raise exception 'a reason was saved without a decision';
  exception when check_violation then null; end;

  update public.pipeline_services set settings = saved_takeaways where name = 'takeaways';
  update public.pipeline_services set settings = saved_checker where name = 'checker';
end $$;

reset role;

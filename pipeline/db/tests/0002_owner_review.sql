\set ON_ERROR_STOP on
set role service_role;

update public.pipeline_services set settings = '{"activeVersion":"tk2"}' where name = 'takeaways';
update public.pipeline_services set settings = '{"activeVersion":"kw2"}' where name = 'keywords';
update public.pipeline_services set settings = '{"activeVersion":"ck2"}' where name = 'checker';
update public.pipeline_transcripts
set segments = '[{"i":1,"start":5,"text":"Uncited context."},{"i":2,"start":17,"text":"AeroBox has a removable filter."},{"i":3,"start":31,"text":"We tried the removable filter."}]',
    segment_count = 3
where video_id = 'aaaaaaaaaaa';

insert into public.pipeline_takeaways (video_id, version, position, text, segment_from, segment_to, quote)
values
  ('aaaaaaaaaaa', 'tk2', 1, 'The filter can be removed.', 2, 3, 'AeroBox has a removable filter. We tried the removable filter.'),
  ('aaaaaaaaaaa', 'tk2', 2, 'The filter was tested.', 3, 3, 'We tried the removable filter.'),
  ('aaaaaaaaaaa', 'tk2', 3, 'The filter never clogs.', 3, 3, 'We tried the removable filter.');
insert into public.pipeline_keywords (video_id, version, name, kind, segments)
values ('aaaaaaaaaaa', 'kw2', 'AeroBox', 'product', '{2}'),
       ('aaaaaaaaaaa', 'kw2', 'Missing citation', 'product', '{5}');
insert into public.pipeline_verdicts (item_type, item_id, video_id, checker_version, verdict, confidence, owner_decision)
select 'takeaway', id, video_id, 'ck2',
       case when position = 1 or version = 'tk1' then 'borderline' when position = 2 then 'pass' else 'fail' end,
       0.455, null
from public.pipeline_takeaways
union all
select 'keyword', id, video_id, 'ck2', 'borderline', null, null from public.pipeline_keywords
union all
select 'keyword', id, video_id, 'ck1', 'borderline', null, null from public.pipeline_keywords;

do $$
declare stage record;
begin
  assert (select count(*) from public.pipeline_owner_review_queue) = 3, 'only active and undecided borderline items';
  select * into strict stage from public.pipeline_owner_review_queue where item_type = 'takeaway';
  assert stage.confidence = 0.455 and stage.segment_ids = '{2,3}'::integer[], 'exact confidence and segment numbers';
  assert stage.cited_segments[1]->>'text' = 'AeroBox has a removable filter.', 'first source segment';
  assert stage.cited_segments[2]->>'text' = 'We tried the removable filter.', 'second source segment';
  assert not public.pipeline_decide_owner_review('takeaway', stage.item_id::bigint, 'ck2', '0', 'approve'), 'stale revision is refused';
  assert public.pipeline_decide_owner_review('takeaway', stage.item_id::bigint, 'ck2', stage.revision, 'approve'), 'owner approval recorded';
  assert not public.pipeline_decide_owner_review('takeaway', stage.item_id::bigint, 'ck2', stage.revision, 'reject'), 'second decision cannot overwrite';
  assert exists (select 1 from public.pipeline_verdicts where item_type = 'takeaway' and item_id = stage.item_id::bigint
    and checker_version = 'ck2' and owner_decision = 'approve' and owner_decided_at is not null), 'decision persisted on the verdict';
  assert exists (select 1 from public.pipeline_published_takeaways where id = stage.item_id::bigint), 'existing publication view reads owner approval';

  select * into strict stage from public.pipeline_owner_review_queue where item = 'AeroBox';
  assert stage.confidence is null and cardinality(stage.cited_segments) = 1, 'keyword has only its cited segment';
  assert public.pipeline_decide_owner_review('keyword', stage.item_id::bigint, 'ck2', stage.revision, 'reject'), 'owner rejection recorded';
  assert not exists (select 1 from public.pipeline_published_keywords where id = stage.item_id::bigint), 'rejected keyword remains withheld';
  assert (select count(*) from public.pipeline_owner_review_queue) = 1, 'decisions disappear from the queue';

  select * into strict stage from public.pipeline_owner_review_queue;
  assert cardinality(stage.cited_segments) = 0, 'missing citation remains visible';
  assert not public.pipeline_decide_owner_review('keyword', stage.item_id::bigint, 'ck2', stage.revision, 'approve'), 'missing evidence blocks approval';
  update public.pipeline_services set settings = '{"activeVersion":"ck3"}' where name = 'checker';
  assert not public.pipeline_decide_owner_review('keyword', stage.item_id::bigint, 'ck2', stage.revision, 'reject'), 'an inactive verdict cannot be decided';
end $$;
reset role;

set role anon;
do $$ begin
  begin perform 1 from public.pipeline_owner_review_queue; raise exception 'anon read owner reviews';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

set role authenticated;
do $$ begin
  begin perform public.pipeline_decide_owner_review('keyword', 1, 'ck2', '0', 'reject'); raise exception 'reader decided owner verdict';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

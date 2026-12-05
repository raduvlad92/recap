begin;

-- Exact active draft and checker versions, using the same selectors as the
-- published views. The queue only exposes the cited segments.
create view public.pipeline_owner_review_queue with (security_invoker = true) as
with drafts as (
  select 'takeaway'::text as item_type, t.id, t.video_id, t.text as item,
         array(select generate_series(t.segment_from, t.segment_to)) as segment_ids
  from public.pipeline_takeaways t
  join public.pipeline_services s on s.name = 'takeaways'
    and t.version = coalesce(s.settings->>'activeVersion', s.settings->>'version')
  union all
  select 'keyword', k.id, k.video_id, k.name, k.segments
  from public.pipeline_keywords k
  join public.pipeline_services s on s.name = 'keywords'
    and k.version = coalesce(s.settings->>'activeVersion', s.settings->>'version')
)
select v.item_type, v.item_id::text as item_id, v.checker_version, v.xmin::text as revision,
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
       ) as cited_segments
from drafts d
join public.pipeline_verdicts v
  on v.item_type = d.item_type and v.item_id = d.id and v.video_id = d.video_id
join public.pipeline_services checker on checker.name = 'checker'
  and v.checker_version = coalesce(checker.settings->>'activeVersion', checker.settings->>'version')
join public.pipeline_videos video on video.video_id = d.video_id
left join public.pipeline_transcripts t on t.video_id = d.video_id and t.status = 'ready'
where v.verdict = 'borderline' and v.owner_decision is null;

create function public.pipeline_decide_owner_review(
  p_item_type text, p_item_id bigint, p_checker_version text, p_revision text, p_decision text
) returns boolean
language sql volatile security invoker set search_path = '' as $$
  with decided as (
    update public.pipeline_verdicts v
       set owner_decision = p_decision, owner_decided_at = now()
     where v.item_type = p_item_type and v.item_id = p_item_id and v.checker_version = p_checker_version
       and v.verdict = 'borderline' and v.owner_decision is null and v.xmin::text = p_revision
       and p_decision in ('approve', 'reject')
       and exists (
         select 1 from public.pipeline_owner_review_queue q
         where q.item_type = p_item_type and q.item_id = p_item_id::text and q.checker_version = p_checker_version
           and (p_decision = 'reject' or cardinality(q.cited_segments) = cardinality(q.segment_ids))
       )
    returning 1
  )
  select exists (select 1 from decided);
$$;

revoke all on public.pipeline_owner_review_queue from public, anon, authenticated;
grant select on public.pipeline_owner_review_queue to service_role;
revoke all on function public.pipeline_decide_owner_review(text, bigint, text, text, text)
  from public, anon, authenticated;
grant execute on function public.pipeline_decide_owner_review(text, bigint, text, text, text) to service_role;

commit;

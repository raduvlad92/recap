begin;

-- Apply scope before counting or paginating whole source groups.
create function public.admin_grouped_analysis_reviews_scoped(p_page integer, p_day date, p_scope text)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with cutover as (
    select '2026-12-04T12:09:18.252759Z'::timestamptz as at
  ), checked_calls as materialized (
    -- Read receipt bindings once before grouping. Prompt and response text stay private.
    select s.id::text as session_id, s.user_id, q.call_key, q.source_hash,
      s.sources#>>'{0,updateId}' as update_id, s.sources#>>'{0,sourceRevision}' as source_revision
    from public.reader_content_analysis_calls c
    join public.keyword_learning_requests q on q.call_id = c.id and q.source_hash = c.source_revision
    join public.keyword_learning_sessions s on s.id = q.session_id and s.user_id = c.user_id
    where p_scope in ('decision', 'older')
      and c.model = 'openai/gpt-6.1-sol-pro' and c.state = 'settled'
      and c.actual_usd is not null and c.provider_id is not null
      and q.completed and q.error_code is null and q.source_ordinal = 1
      and s.sources#>>'{0,sourceHash}' = q.source_hash
      and q.request_payload#>>'{request,role}' = 'checker'
      and q.request_payload->>'originalKey' like 'automatic-video:v1:%'
  ), pending as materialized (
    select q.*, coalesce(nullif(q.source_url, ''), q.origin || ':' || q.id::text) as group_key
    from public.admin_analysis_review_queue q
    cross join cutover
    left join public.admin_analysis_reviews r
      on p_scope in ('decision', 'older') and q.origin = 'analysis' and r.id = q.id
    left join lateral (
      select case when jsonb_typeof(r.provenance->'confidencePercent') = 'number' then
        case when (r.provenance->>'confidencePercent')::numeric between 0 and 100
          then (r.provenance->>'confidencePercent')::numeric end end as score
    ) scalar on true
    left join lateral (
      select count(*) as proposed, count(scored.score) as scored, min(scored.score) as score
      from jsonb_array_elements(case when jsonb_typeof(q.proposal->'highlights') = 'array'
        then q.proposal->'highlights' else '[]'::jsonb end) point
      cross join lateral (
        select min(case when jsonb_typeof(finding->'confidencePercent') = 'number'
          then (finding->>'confidencePercent')::numeric end) filter (
            where case when jsonb_typeof(finding->'confidencePercent') = 'number'
              then (finding->>'confidencePercent')::numeric between 0 and 100 else false end
          ) as score
        from jsonb_array_elements(case when jsonb_typeof(r.provenance->'findings') = 'array'
          then r.provenance->'findings' else '[]'::jsonb end) finding
        where finding->>'textHash' = encode(sha256(convert_to(point->>'text', 'UTF8')), 'hex')
          and finding->>'quoteHash' = encode(sha256(convert_to(point->>'evidenceQuote', 'UTF8')), 'hex')
      ) scored
    ) recap on q.kind = 'recap' and jsonb_typeof(r.provenance->'findings') = 'array'
    cross join lateral (
      select scalar.score is not null or coalesce(recap.scored > 0, false) as has_score,
        coalesce(scalar.score >= 50, recap.proposed > 0 and recap.scored = recap.proposed and recap.score >= 50, false) as confident,
        case when q.created_at < cutover.at and r.provenance->>'origin' = 'automatic_content'
          then scalar.score is not null or coalesce(recap.scored > 0, false)
            or exists (
              select 1 from checked_calls c
              where c.session_id = r.provenance->>'sessionId' and c.user_id = r.user_id
                and c.update_id = r.update_id and c.source_hash = r.content_hash
                and c.source_revision = r.provenance->>'sourceRevision'
                and jsonb_typeof(r.provenance->'callKeys') = 'array'
                and (r.provenance->'callKeys') ? c.call_key
            )
          else false end as checked_earlier
    ) confidence
    where q.status = 'pending'
      and (p_day is null or (q.created_at >= (p_day::timestamp at time zone 'UTC')
        and q.created_at < ((p_day + 1)::timestamp at time zone 'UTC')))
      and case p_scope
        when 'all' then true
        when 'older' then q.created_at < cutover.at and not confidence.has_score and not confidence.checked_earlier
        when 'decision' then (q.created_at >= cutover.at or confidence.checked_earlier) and not confidence.confident
          and case
            when q.kind = 'keyword' then nullif(btrim(q.proposal->>'label'), '') is not null
            when jsonb_typeof(q.proposal->'highlights') = 'array' then jsonb_array_length(q.proposal->'highlights') > 0
            else false end
        else false end
  ), groups as materialized (
    select group_key, max(created_at) as newest from pending group by group_key
  ), chosen as (
    select group_key, newest from groups order by newest desc, group_key limit 6 offset greatest(0, p_page) * 6
  ), scored as (
    select p.*, c.newest, public.admin_video_review_score(r, a) as quality_score
    from chosen c join pending p using (group_key)
    left join public.admin_analysis_reviews r on p.origin = 'analysis' and r.id = p.id
    left join public.reader_source_updates a on (a.user_id, a.id) = (r.user_id, r.update_id)
  )
  select jsonb_build_object(
    'reviews', coalesce((select jsonb_agg(
      jsonb_build_object('id', id, 'origin', origin, 'kind', kind, 'status', status, 'proposal',
        case when kind = 'keyword' then jsonb_build_object('label', proposal->>'label') else '{}'::jsonb end,
        'reason', reason, 'updated_at', updated_at, 'created_at', created_at, 'source_title', source_title, 'source_url', source_url,
        'quality_score', quality_score)
      order by newest desc, group_key, quality_score desc nulls last, kind, id) from scored), '[]'::jsonb),
    'total', (select count(*) from pending),
    'groupTotal', (select count(*) from groups), 'page', p_page, 'pageSize', 6
  )
$$;

create or replace function public.admin_grouped_analysis_reviews(p_page integer, p_day date default null)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select public.admin_grouped_analysis_reviews_scoped(p_page, p_day, 'all')
$$;

revoke all on function public.admin_grouped_analysis_reviews_scoped(integer, date, text) from public, anon, authenticated;
grant execute on function public.admin_grouped_analysis_reviews_scoped(integer, date, text) to service_role;

commit;

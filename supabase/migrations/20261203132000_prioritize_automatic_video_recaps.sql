begin;

-- Replace only the queue selection. The finite session, grant, source locks,
-- per-call limits, day limits and provider reservation guards remain in place.
do $migration$
declare
  definition text := pg_get_functiondef('recap_internal.claim_automatic_content_task(integer,text)'::regprocedure);
  prior text := $old$       and source_state.channel_id=any(scope.channel_ids)) end)
 order by q.created_at,q.update_id,case q.task when'recap'then 0 else 1 end,q.id limit 1;$old$;
  precedence text := $new$       and source_state.channel_id=any(scope.channel_ids))
     and (q.task = 'recap' or exists (
       select 1 from public.automatic_content_tasks recap
       where (recap.user_id,recap.update_id,recap.content_hash,recap.task) = (q.user_id,q.update_id,q.content_hash,'recap')
        and recap.state in ('review','blocked','failed')
        and recap.error_code is distinct from 'analysis_daily_budget_exhausted'
     ) or exists (
       select 1 from public.reader_source_updates archive
       where (archive.user_id,archive.id) = (q.user_id,q.update_id)
        and archive.record#>>'{videoSummary,captionHash}' = q.content_hash
        and archive.record#>>'{videoSummary,status}' = 'ready'
     )) end)
 order by case when p_pilot_release is not null and q.task = 'recap' then 0 else 1 end,
  q.created_at,q.update_id,case q.task when'recap'then 0 else 1 end,q.id limit 1;$new$;
begin
  if length(definition) - length(replace(definition, prior, '')) <> length(prior) then
    raise exception 'Unexpected pilot task selection';
  end if;
  execute replace(definition, prior, precedence);
end;
$migration$;

commit;

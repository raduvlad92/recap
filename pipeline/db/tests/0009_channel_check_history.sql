-- Rehearsal checks for 0009_channel_check_history.sql: channels start with an empty history,
-- the service role can write one, and a malformed or oversized history is refused.
\set ON_ERROR_STOP on
set role service_role;

do $$ begin
  assert (select bool_and(check_history = '[]'::jsonb) from public.pipeline_channels), 'existing channels start empty';
  update public.pipeline_channels set check_history = '[{"at":"2026-12-12T07:15:00Z","status":"fallback","error":"Feed unavailable: HTTP 503"}]'
    where channel_id = 'UCeeFfhMcJa1kjtfZAGskOCA';
  assert (select check_history->0->>'status' from public.pipeline_channels where channel_id = 'UCeeFfhMcJa1kjtfZAGskOCA') = 'fallback';
  begin
    update public.pipeline_channels set check_history = '{"status":"ok"}' where channel_id = 'UCeeFfhMcJa1kjtfZAGskOCA';
    raise exception 'an object history was accepted';
  exception when check_violation then null;
  end;
  begin
    update public.pipeline_channels set check_history = (select jsonb_agg(jsonb_build_object('status', 'ok')) from generate_series(1, 201))
      where channel_id = 'UCeeFfhMcJa1kjtfZAGskOCA';
    raise exception 'an oversized history was accepted';
  exception when check_violation then null;
  end;
  update public.pipeline_channels set check_history = '[]' where channel_id = 'UCeeFfhMcJa1kjtfZAGskOCA';
end $$;

reset role;

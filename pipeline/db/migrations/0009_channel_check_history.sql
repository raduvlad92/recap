begin;

-- The last discovery checks of each channel, newest first: [{"at": iso, "status": "ok"|"fallback"|"error",
-- "error"?: text}]. "fallback" means the public feed failed and the channel's videos page was read instead.
-- Discovery keeps at most 96 entries (one day at its 15-minute schedule), so an outage shows when it started.
-- Additive: existing rows get an empty history.
alter table public.pipeline_channels
  add column check_history jsonb not null default '[]'::jsonb,
  add constraint pipeline_channels_check_history_check
    check (jsonb_typeof(check_history) = 'array' and jsonb_array_length(check_history) <= 200);

commit;

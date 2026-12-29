-- Rehearsal checks for 0011_social_run_posts.sql: runs start with an unknown count, the service role
-- records one, and a negative count is refused.
\set ON_ERROR_STOP on
set role service_role;

insert into public.pipeline_social_runs (platform, check_date, channel_ids, since_at, started_at, max_charge_usd)
  values ('instagram', '2026-12-29', array['instagram:pilot'], now() - interval '2 days', now(), 0.009);
do $$ begin
  assert (select posts from public.pipeline_social_runs where platform = 'instagram' and check_date = '2026-12-29') is null, 'starts unknown';
  update public.pipeline_social_runs set posts = 0, processed_at = now() where platform = 'instagram' and check_date = '2026-12-29';
  assert (select posts from public.pipeline_social_runs where platform = 'instagram' and check_date = '2026-12-29') = 0, 'zero is recorded';
  begin
    update public.pipeline_social_runs set posts = -1 where platform = 'instagram' and check_date = '2026-12-29';
    raise exception 'a negative count was accepted';
  exception when check_violation then null;
  end;
end $$;

reset role;

begin;

-- How many attributable posts a finished social run returned (new or already known). Zero means every
-- channel in the run came back partial or failed. GET /api/health reports `instagram_stale` when the
-- last two Instagram runs both found nothing. Additive: earlier runs stay null (unknown).
alter table public.pipeline_social_runs
  add column posts integer check (posts is null or posts >= 0);

commit;

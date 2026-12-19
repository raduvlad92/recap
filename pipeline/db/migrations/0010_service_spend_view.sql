begin;

-- Each service's monthly budget next to what it has spent this UTC month (the same month as
-- pipeline_month_spend), so GET /api/health can check budgets in one small read instead of
-- fetching every spend row of the month. Additive and read-only; service role only.
create view public.pipeline_service_spend with (security_invoker = true) as
  select s.name, s.enabled, s.monthly_budget_usd,
    coalesce((select sum(p.usd) from public.pipeline_spend p
      where p.service = s.name
        and p.created_at >= (date_trunc('month', now() at time zone 'utc') at time zone 'utc')), 0) as month_spend_usd
  from public.pipeline_services s;

revoke all on table public.pipeline_service_spend from public, anon, authenticated;
grant select on table public.pipeline_service_spend to service_role;

commit;

-- Rehearsal checks for 0010_service_spend_view.sql: one row per service with this month's spend only,
-- readable by the service role and by nobody else.
\set ON_ERROR_STOP on
set role service_role;

insert into public.pipeline_spend (service, provider, ref, usd) values ('checker', 'openrouter', 'gen-0010-a', 0.25), ('checker', 'openrouter', 'gen-0010-b', 0.5);
insert into public.pipeline_spend (service, provider, ref, usd, created_at) values ('checker', 'openrouter', 'gen-0010-old', 9, now() - interval '40 days');
do $$ begin
  assert (select count(*) from public.pipeline_service_spend) = (select count(*) from public.pipeline_services), 'one row per service';
  assert (select month_spend_usd from public.pipeline_service_spend where name = 'checker') = 0.75, 'this month only';
  assert (select month_spend_usd from public.pipeline_service_spend where name = 'takeaways') = public.pipeline_month_spend('takeaways'), 'matches pipeline_month_spend';
  assert (select month_spend_usd from public.pipeline_service_spend where name = 'recap') = 0, 'no spend reads as zero';
end $$;
delete from public.pipeline_spend where ref like 'gen-0010-%';

reset role;
set role anon;
do $$ begin
  begin perform 1 from public.pipeline_service_spend limit 1; raise exception 'anon read pipeline_service_spend';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
set role authenticated;
do $$ begin
  begin perform 1 from public.pipeline_service_spend limit 1; raise exception 'authenticated read pipeline_service_spend';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

\set ON_ERROR_STOP on
set role service_role;
do $$ begin
  assert exists (select 1 from information_schema.columns where table_schema = 'public'
    and table_name = 'pipeline_owner_review_queue' and column_name = 'reasons' and data_type = 'ARRAY'), 'queue shows the checker reasons';
end $$;
reset role;
set role anon;
do $$ begin
  begin perform 1 from public.pipeline_owner_review_queue; raise exception 'anon read owner reviews';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

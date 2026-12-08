-- Rehearsal checks for 0001_pipeline_foundation.sql on a disposable Postgres
-- that mimics Supabase's API roles. Run by pipeline/db/rehearse.sh.
\set ON_ERROR_STOP on
set role service_role;

-- The original comparison seeds and budgets are present.
do $$ begin
  assert (select count(*) from public.pipeline_services where name <> 'guides') = 6, 'six comparison services';
  assert (select count(*) from public.pipeline_services where name <> 'guides' and enabled) = 0, 'comparison services start off';
  assert (select sum(monthly_budget_usd) from public.pipeline_services where name <> 'guides') = 2.00, 'comparison budgets total $2';
  assert (select count(*) from public.pipeline_channels) = 3, 'three pilot channels';
end $$;

insert into public.pipeline_videos (video_id, channel_id, title, url, published_at, is_short) values
  ('aaaaaaaaaaa', 'UCeeFfhMcJa1kjtfZAGskOCA', 'Normal video', 'https://www.youtube.com/watch?v=aaaaaaaaaaa', now(), null),
  ('bbbbbbbbbbb', 'UCeeFfhMcJa1kjtfZAGskOCA', 'A Short', 'https://www.youtube.com/shorts/bbbbbbbbbbb', now(), true),
  ('ccccccccccc', 'UChIs72whgZI9w6d6FhwGGHA', 'Other video', 'https://www.youtube.com/watch?v=ccccccccccc', now(), false);

-- Claiming transcripts: Shorts and unknown IDs are excluded; a second claim gets nothing.
do $$ declare first text[]; second text[]; begin
  select array_agg(x order by x) into first from public.pipeline_claim_transcripts(array['aaaaaaaaaaa','bbbbbbbbbbb','ccccccccccc','zzzzzzzzzzz']) x;
  assert first = array['aaaaaaaaaaa','ccccccccccc'], 'claims the two normal videos: ' || coalesce(first::text, 'null');
  select array_agg(x) into second from public.pipeline_claim_transcripts(array['aaaaaaaaaaa','ccccccccccc']) x;
  assert second is null, 'no double claim';
end $$;

-- A failed transcript is retried only when due.
update public.pipeline_transcripts set status = 'failed', next_attempt_at = now() + interval '1 hour' where video_id = 'ccccccccccc';
do $$ begin
  assert (select count(*) from public.pipeline_claim_transcripts(array['ccccccccccc'])) = 0, 'not due yet';
  assert (select count(*) from public.pipeline_claim_transcripts(array['ccccccccccc'], now() + interval '2 hours')) = 1, 'due later';
  assert (select attempts from public.pipeline_transcripts where video_id = 'ccccccccccc') = 2, 'attempt counted';
end $$;

-- A ready transcript must be complete.
do $$ begin
  begin
    update public.pipeline_transcripts set status = 'ready' where video_id = 'aaaaaaaaaaa';
    raise exception 'incomplete ready transcript was accepted';
  exception when check_violation then null;
  end;
end $$;
update public.pipeline_transcripts set status = 'ready', segments = '[{"i":1,"start":0,"text":"The base model starts at 1,299 dollars."}]',
  segment_count = 1, char_count = 40, text_sha256 = repeat('a', 64), ready_at = now() where video_id = 'aaaaaaaaaaa';

-- Pending analysis and claims.
do $$ begin
  assert (select array_agg(x) from public.pipeline_pending_analysis('takeaways', 'tk1') x) = array['aaaaaaaaaaa'], 'one pending takeaway video';
  assert public.pipeline_claim_analysis('takeaways', 'aaaaaaaaaaa', 'tk1'), 'first claim wins';
  assert not public.pipeline_claim_analysis('takeaways', 'aaaaaaaaaaa', 'tk1'), 'second claim loses while leased';
  assert (select count(*) from public.pipeline_pending_analysis('takeaways', 'tk1')) = 0, 'leased job is not pending';
  assert public.pipeline_claim_analysis('takeaways', 'aaaaaaaaaaa', 'tk1', 600, now() + interval '11 minutes'), 'expired lease can be reclaimed';
  assert (select attempts from public.pipeline_analysis_runs where service = 'takeaways') = 2, 'reclaim counts an attempt';
end $$;
update public.pipeline_analysis_runs set status = 'done', finished_at = now(), lease_until = null where service = 'takeaways';

-- Drafts, checks and publication through the active versions.
insert into public.pipeline_takeaways (video_id, version, position, text, segment_from, segment_to, quote)
  values ('aaaaaaaaaaa', 'tk1', 1, 'The base model costs $1,299.', 1, 1, 'The base model starts at 1,299 dollars.');
do $$ begin
  assert (select array_agg(kind || '/' || version) from public.pipeline_pending_checks('ck1')) = array['takeaways/tk1'], 'one pending check';
end $$;
insert into public.pipeline_verdicts (item_type, item_id, video_id, checker_version, verdict, confidence)
  select 'takeaway', id, video_id, 'ck1', 'pass', 0.9 from public.pipeline_takeaways;
do $$ begin
  assert (select count(*) from public.pipeline_published_takeaways) = 1, 'passed takeaway is published';
  update public.pipeline_verdicts set owner_decision = 'reject';
  assert (select count(*) from public.pipeline_published_takeaways) = 0, 'owner rejection hides it';
  update public.pipeline_verdicts set verdict = 'borderline', owner_decision = null;
  assert (select count(*) from public.pipeline_published_takeaways) = 0, 'borderline waits for the owner';
  update public.pipeline_verdicts set owner_decision = 'approve';
  assert (select count(*) from public.pipeline_published_takeaways) = 1, 'owner approval publishes borderline';
  update public.pipeline_services set settings = settings || '{"activeVersion":"tk2"}' where name = 'takeaways';
  assert (select count(*) from public.pipeline_published_takeaways) = 0, 'only the active version is published';
end $$;

-- Spend this UTC month only, idempotent by reference.
insert into public.pipeline_spend (service, provider, ref, usd) values ('takeaways', 'openrouter', 'gen-1', 0.03);
insert into public.pipeline_spend (service, provider, ref, usd) values ('takeaways', 'openrouter', 'gen-1', 0.03) on conflict do nothing;
insert into public.pipeline_spend (service, provider, ref, usd, created_at) values ('takeaways', 'openrouter', 'gen-old', 5, now() - interval '40 days');
do $$ begin
  assert public.pipeline_month_spend('takeaways') = 0.03, 'month spend: ' || public.pipeline_month_spend('takeaways');
end $$;

reset role;

-- The public API roles cannot see or call anything.
set role anon;
do $$ begin
  begin perform 1 from public.pipeline_videos limit 1; raise exception 'anon read pipeline_videos';
  exception when insufficient_privilege then null; end;
  begin perform public.pipeline_month_spend('takeaways'); raise exception 'anon executed pipeline_month_spend';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
set role authenticated;
do $$ begin
  begin perform 1 from public.pipeline_published_takeaways limit 1; raise exception 'authenticated read published view';
  exception when insufficient_privilege then null; end;
  begin perform public.pipeline_claim_analysis('takeaways', 'aaaaaaaaaaa', 'tk1'); raise exception 'authenticated claimed work';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
\echo REHEARSAL PASSED

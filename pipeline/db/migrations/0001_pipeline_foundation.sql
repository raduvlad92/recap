-- Pipeline v2 foundation, 5 December 2026. See docs/pipeline/DESIGN.md.
-- Additive only: new pipeline_* tables, views and functions. No existing
-- object is read, changed or dropped. Only the service role can use them.
begin;

create table public.pipeline_services (
  name text primary key check (name in ('discovery','transcripts','takeaways','keywords','checker','recap')),
  enabled boolean not null default false,
  monthly_budget_usd numeric(10,4) not null default 0 check (monthly_budget_usd >= 0 and monthly_budget_usd <= 50),
  settings jsonb not null default '{}'::jsonb check (jsonb_typeof(settings) = 'object'),
  updated_at timestamptz not null default now()
);

create table public.pipeline_channels (
  channel_id text primary key check (channel_id ~ '^UC[A-Za-z0-9_-]{22}$'),
  platform text not null default 'youtube' check (platform = 'youtube'),
  title text check (title is null or length(title) <= 300),
  enabled boolean not null default true,
  added_at timestamptz not null default now(),
  last_checked_at timestamptz,
  last_check_status text check (last_check_status is null or last_check_status in ('ok','error')),
  last_check_error text check (last_check_error is null or length(last_check_error) <= 500)
);

create table public.pipeline_videos (
  video_id text primary key check (video_id ~ '^[A-Za-z0-9_-]{11}$'),
  channel_id text not null references public.pipeline_channels(channel_id),
  title text not null check (length(title) between 1 and 500),
  url text not null check (url ~ '^https://www\.youtube\.com/(watch\?v=|shorts/)[A-Za-z0-9_-]{11}$'),
  published_at timestamptz not null,
  is_short boolean,
  discovered_at timestamptz not null default now()
);
create index pipeline_videos_channel_published_idx on public.pipeline_videos (channel_id, published_at desc);
create index pipeline_videos_discovered_idx on public.pipeline_videos (discovered_at desc);

create table public.pipeline_transcripts (
  video_id text primary key references public.pipeline_videos(video_id) on delete cascade,
  status text not null check (status in ('requested','ready','no_captions','short','failed','unavailable')),
  attempts integer not null default 0 check (attempts >= 0),
  next_attempt_at timestamptz,
  run_id text,
  language text check (language is null or length(language) <= 20),
  duration_seconds integer check (duration_seconds is null or duration_seconds >= 0),
  segments jsonb check (segments is null or jsonb_typeof(segments) = 'array'),
  segment_count integer check (segment_count is null or segment_count >= 0),
  char_count integer check (char_count is null or (char_count >= 0 and char_count <= 400000)),
  text_sha256 text check (text_sha256 is null or text_sha256 ~ '^[a-f0-9]{64}$'),
  error text check (error is null or length(error) <= 500),
  requested_at timestamptz,
  ready_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint pipeline_transcripts_ready_complete check (
    status <> 'ready' or (segments is not null and segment_count > 0 and text_sha256 is not null and ready_at is not null)
  )
);
create index pipeline_transcripts_status_idx on public.pipeline_transcripts (status, next_attempt_at);

create table public.pipeline_apify_runs (
  run_id text primary key check (run_id ~ '^[A-Za-z0-9]{8,40}$'),
  dataset_id text check (dataset_id is null or dataset_id ~ '^[A-Za-z0-9]{8,40}$'),
  video_ids text[] not null check (cardinality(video_ids) between 1 and 50),
  status text not null check (length(status) between 1 and 40),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  usage_usd numeric(12,6) check (usage_usd is null or usage_usd >= 0),
  processed_at timestamptz,
  error text check (error is null or length(error) <= 500)
);
create index pipeline_apify_runs_open_idx on public.pipeline_apify_runs (started_at) where processed_at is null;

create table public.pipeline_spend (
  id bigint generated always as identity primary key,
  service text not null references public.pipeline_services(name),
  provider text not null check (provider in ('apify','openrouter')),
  ref text not null check (length(ref) between 1 and 200),
  usd numeric(12,6) not null check (usd >= 0 and usd < 100),
  estimated boolean not null default false,
  created_at timestamptz not null default now(),
  unique (service, provider, ref)
);
create index pipeline_spend_month_idx on public.pipeline_spend (service, created_at);

create table public.pipeline_analysis_runs (
  service text not null check (service in ('takeaways','keywords','checker')),
  video_id text not null references public.pipeline_videos(video_id) on delete cascade,
  version text not null check (version ~ '^[a-z0-9][a-z0-9._:/-]{0,119}$'),
  status text not null check (status in ('running','done','failed','skipped')),
  attempts integer not null default 1 check (attempts >= 0),
  lease_until timestamptz,
  next_attempt_at timestamptz,
  model text check (model is null or length(model) <= 150),
  cost_usd numeric(12,6) check (cost_usd is null or cost_usd >= 0),
  error text check (error is null or length(error) <= 500),
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  primary key (service, video_id, version)
);
create index pipeline_analysis_runs_status_idx on public.pipeline_analysis_runs (service, status, next_attempt_at);

create table public.pipeline_takeaways (
  id bigint generated always as identity primary key,
  video_id text not null references public.pipeline_videos(video_id) on delete cascade,
  version text not null check (version ~ '^[a-z0-9][a-z0-9._:/-]{0,119}$'),
  position smallint not null check (position between 1 and 10),
  text text not null check (length(text) between 10 and 400),
  segment_from integer not null check (segment_from >= 1),
  segment_to integer not null check (segment_to >= segment_from and segment_to - segment_from <= 7),
  quote text not null check (length(quote) between 1 and 6000),
  start_seconds numeric(9,2) check (start_seconds is null or start_seconds >= 0),
  created_at timestamptz not null default now(),
  unique (video_id, version, position)
);

create table public.pipeline_keywords (
  id bigint generated always as identity primary key,
  video_id text not null references public.pipeline_videos(video_id) on delete cascade,
  version text not null check (version ~ '^[a-z0-9][a-z0-9._:/-]{0,119}$'),
  name text not null check (length(name) between 1 and 120),
  kind text not null check (kind in ('person','organization','product','place','topic','other')),
  relevance numeric(4,3) check (relevance is null or (relevance >= 0 and relevance <= 1)),
  segments integer[] not null check (cardinality(segments) between 1 and 20),
  created_at timestamptz not null default now()
);
create unique index pipeline_keywords_unique_idx on public.pipeline_keywords (video_id, version, lower(name));

create table public.pipeline_verdicts (
  item_type text not null check (item_type in ('takeaway','keyword')),
  item_id bigint not null,
  video_id text not null references public.pipeline_videos(video_id) on delete cascade,
  checker_version text not null check (checker_version ~ '^[a-z0-9][a-z0-9._:/-]{0,119}$'),
  verdict text not null check (verdict in ('pass','borderline','fail')),
  confidence numeric(4,3) check (confidence is null or (confidence >= 0 and confidence <= 1)),
  reasons text[] not null default '{}',
  owner_decision text check (owner_decision is null or owner_decision in ('approve','reject')),
  owner_decided_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (item_type, item_id, checker_version)
);
create index pipeline_verdicts_video_idx on public.pipeline_verdicts (video_id);

-- Sum of recorded spend for one service in the current UTC month.
create function public.pipeline_month_spend(p_service text) returns numeric
language sql stable security invoker set search_path = '' as $$
  select coalesce(sum(s.usd), 0) from public.pipeline_spend s
  where s.service = p_service
    and s.created_at >= (date_trunc('month', now() at time zone 'utc') at time zone 'utc');
$$;

-- Atomically claim transcript work for known, non-Short videos: new videos,
-- or retryable ones whose next attempt is due. Returns the claimed IDs.
create function public.pipeline_claim_transcripts(p_video_ids text[], p_now timestamptz default now())
returns setof text language plpgsql security invoker set search_path = '' as $$
begin
  return query
  with candidates as (
    select v.video_id from public.pipeline_videos v
    where v.video_id = any(p_video_ids) and v.is_short is not true
  ), inserted as (
    insert into public.pipeline_transcripts (video_id, status, attempts, requested_at, updated_at)
    select c.video_id, 'requested', 1, p_now, p_now from candidates c
    on conflict (video_id) do nothing
    returning video_id
  ), retried as (
    update public.pipeline_transcripts t
       set status = 'requested', attempts = t.attempts + 1, requested_at = p_now, updated_at = p_now,
           error = null, next_attempt_at = null, run_id = null
     where t.video_id in (select c.video_id from candidates c)
       and t.status in ('failed', 'no_captions')
       and t.next_attempt_at is not null and t.next_attempt_at <= p_now
     returning t.video_id
  )
  select i.video_id from inserted i union all select r.video_id from retried r;
end $$;

-- Atomically claim one analysis job. A new job, a failed job whose retry is
-- due, or a running job whose lease expired; at most five attempts.
create function public.pipeline_claim_analysis(p_service text, p_video_id text, p_version text,
  p_lease_seconds integer default 600, p_now timestamptz default now())
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  insert into public.pipeline_analysis_runs (service, video_id, version, status, attempts, lease_until, started_at)
  values (p_service, p_video_id, p_version, 'running', 1, p_now + make_interval(secs => p_lease_seconds), p_now)
  on conflict (service, video_id, version) do nothing;
  if found then return true; end if;
  update public.pipeline_analysis_runs r
     set status = 'running', attempts = r.attempts + 1, lease_until = p_now + make_interval(secs => p_lease_seconds),
         started_at = p_now, finished_at = null, error = null, next_attempt_at = null
   where r.service = p_service and r.video_id = p_video_id and r.version = p_version and r.attempts < 5
     and ((r.status = 'failed' and r.next_attempt_at is not null and r.next_attempt_at <= p_now)
       or (r.status = 'running' and r.lease_until < p_now));
  return found;
end $$;

-- Videos with a ready transcript that still need one analysis service at one version.
create function public.pipeline_pending_analysis(p_service text, p_version text, p_limit integer default 20,
  p_now timestamptz default now())
returns setof text language sql stable security invoker set search_path = '' as $$
  select t.video_id from public.pipeline_transcripts t
  left join public.pipeline_analysis_runs r
    on r.service = p_service and r.video_id = t.video_id and r.version = p_version
  where t.status = 'ready'
    and (r.video_id is null
      or (r.status = 'failed' and r.attempts < 5 and r.next_attempt_at is not null and r.next_attempt_at <= p_now)
      or (r.status = 'running' and r.lease_until < p_now and r.attempts < 5))
  order by t.ready_at desc
  limit least(greatest(p_limit, 1), 100);
$$;

-- Finished drafts of the active takeaway/keyword versions that still need a
-- check at one checker version. The checker's run version is
-- '<checker version>:<kind>:<draft version>'.
create function public.pipeline_pending_checks(p_checker_version text, p_limit integer default 20,
  p_now timestamptz default now())
returns table(video_id text, kind text, version text) language sql stable security invoker set search_path = '' as $$
  select d.video_id, d.service, d.version from public.pipeline_analysis_runs d
  left join public.pipeline_analysis_runs c
    on c.service = 'checker' and c.video_id = d.video_id
   and c.version = p_checker_version || ':' || d.service || ':' || d.version
  where d.service in ('takeaways', 'keywords') and d.status = 'done'
    and (c.video_id is null
      or (c.status = 'failed' and c.attempts < 5 and c.next_attempt_at is not null and c.next_attempt_at <= p_now)
      or (c.status = 'running' and c.lease_until < p_now and c.attempts < 5))
  order by d.finished_at desc nulls last
  limit least(greatest(p_limit, 1), 100);
$$;

create view public.pipeline_published_takeaways with (security_invoker = true) as
select t.id, t.video_id, t.version, t.position, t.text, t.segment_from, t.segment_to, t.quote, t.start_seconds,
       v.verdict, v.confidence, v.checker_version
from public.pipeline_takeaways t
join public.pipeline_services st on st.name = 'takeaways'
 and t.version = coalesce(st.settings->>'activeVersion', st.settings->>'version')
join public.pipeline_services sc on sc.name = 'checker'
join public.pipeline_verdicts v on v.item_type = 'takeaway' and v.item_id = t.id
 and v.checker_version = coalesce(sc.settings->>'activeVersion', sc.settings->>'version')
where (v.verdict = 'pass' and v.owner_decision is distinct from 'reject')
   or (v.verdict = 'borderline' and v.owner_decision = 'approve');

create view public.pipeline_published_keywords with (security_invoker = true) as
select k.id, k.video_id, k.version, k.name, k.kind, k.relevance, k.segments,
       v.verdict, v.confidence, v.checker_version
from public.pipeline_keywords k
join public.pipeline_services sk on sk.name = 'keywords'
 and k.version = coalesce(sk.settings->>'activeVersion', sk.settings->>'version')
join public.pipeline_services sc on sc.name = 'checker'
join public.pipeline_verdicts v on v.item_type = 'keyword' and v.item_id = k.id
 and v.checker_version = coalesce(sc.settings->>'activeVersion', sc.settings->>'version')
where (v.verdict = 'pass' and v.owner_decision is distinct from 'reject')
   or (v.verdict = 'borderline' and v.owner_decision = 'approve');

-- Service role only. Supabase's default privileges grant new objects to the
-- API roles, so remove them explicitly; RLS stays on with no policies.
do $grants$
declare t text;
begin
  foreach t in array array['pipeline_services','pipeline_channels','pipeline_videos','pipeline_transcripts',
    'pipeline_apify_runs','pipeline_spend','pipeline_analysis_runs','pipeline_takeaways','pipeline_keywords','pipeline_verdicts'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to service_role', t);
  end loop;
  foreach t in array array['pipeline_published_takeaways','pipeline_published_keywords'] loop
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
    execute format('grant select on table public.%I to service_role', t);
  end loop;
end $grants$;
grant usage, select on sequence public.pipeline_spend_id_seq, public.pipeline_takeaways_id_seq, public.pipeline_keywords_id_seq to service_role;
revoke all on function public.pipeline_month_spend(text) from public, anon, authenticated;
revoke all on function public.pipeline_claim_transcripts(text[], timestamptz) from public, anon, authenticated;
revoke all on function public.pipeline_claim_analysis(text, text, text, integer, timestamptz) from public, anon, authenticated;
revoke all on function public.pipeline_pending_analysis(text, text, integer, timestamptz) from public, anon, authenticated;
revoke all on function public.pipeline_pending_checks(text, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.pipeline_month_spend(text), public.pipeline_claim_transcripts(text[], timestamptz),
  public.pipeline_claim_analysis(text, text, text, integer, timestamptz),
  public.pipeline_pending_analysis(text, text, integer, timestamptz),
  public.pipeline_pending_checks(text, integer, timestamptz) to service_role;

-- Everything starts switched off. Budgets total $2 a month during the comparison.
insert into public.pipeline_services (name, enabled, monthly_budget_usd, settings) values
  ('discovery', false, 0, '{"backfillDays": 7}'),
  ('transcripts', false, 0.40, '{"apifyActorId": "h7sDV53CddomktSi5", "apifyBuild": "0.0.340", "maxVideosPerRun": 25, "estimatedUsdPerVideo": 0.006}'),
  ('takeaways', false, 1.00, '{"version": "tk1", "activeVersion": "tk1", "model": "anthropic/claude-sonnet-5.5", "inputUsdPerMillion": 2, "outputUsdPerMillion": 10, "maxTakeaways": 5}'),
  ('keywords', false, 0.10, '{"version": "kw1", "activeVersion": "kw1", "model": "anthropic/claude-haiku-5.5", "inputUsdPerMillion": 0.1, "outputUsdPerMillion": 0.5, "maxKeywords": 15}'),
  ('checker', false, 0.50, '{"version": "ck1", "activeVersion": "ck1", "model": "openai/gpt-6.2-sol", "inputUsdPerMillion": 2, "outputUsdPerMillion": 10, "passConfidence": 0.5}'),
  ('recap', false, 0, '{}');

-- The three pilot channels: TechLinked, ShortCircuit and Gamers Nexus.
insert into public.pipeline_channels (channel_id) values
  ('UCeeFfhMcJa1kjtfZAGskOCA'), ('UCdBK94H6oZT2Q7l0-b0xmMg'), ('UChIs72whgZI9w6d6FhwGGHA');

-- Which pipeline migrations are applied. pipeline/db/apply.sh reads it.
create table public.pipeline_schema_migrations (
  name text primary key check (name ~ '^[0-9]{4}_[a-z0-9_]+$'),
  sha256 text not null check (sha256 ~ '^[a-f0-9]{64}$'),
  applied_at timestamptz not null default now()
);
alter table public.pipeline_schema_migrations enable row level security;
revoke all on table public.pipeline_schema_migrations from public, anon, authenticated;
grant select, insert on table public.pipeline_schema_migrations to service_role;

commit;

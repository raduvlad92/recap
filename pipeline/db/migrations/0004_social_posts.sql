begin;

alter table public.pipeline_channels
  drop constraint pipeline_channels_channel_id_check,
  drop constraint pipeline_channels_platform_check,
  drop constraint pipeline_channels_last_check_status_check,
  add constraint pipeline_channels_last_check_status_check check (last_check_status in ('ok', 'partial', 'error')),
  add constraint pipeline_channels_platform_identity check (
    (platform = 'youtube' and channel_id ~ '^UC[A-Za-z0-9_-]{22}$') or
    (platform = 'instagram' and channel_id ~ '^instagram:[a-z0-9._]{1,30}$') or
    (platform = 'linkedin' and channel_id ~ '^linkedin:(in|company):[a-z0-9_-]{1,100}$')
  );

alter table public.pipeline_videos
  add column post_text text,
  drop constraint pipeline_videos_video_id_check,
  drop constraint pipeline_videos_url_check,
  add constraint pipeline_videos_source_identity check (
    (video_id ~ '^[A-Za-z0-9_-]{11}$' and url ~ '^https://www\.youtube\.com/(watch\?v=|shorts/)[A-Za-z0-9_-]{11}$' and post_text is null) or
    (video_id ~ '^instagram:[A-Za-z0-9_-]{1,32}$' and channel_id like 'instagram:%'
      and url ~ '^https://www\.instagram\.com/(p|reel|tv)/[A-Za-z0-9_-]{1,32}/$' and post_text is not null and length(post_text) between 1 and 5000 and is_short is not true) or
    (video_id ~ '^linkedin:[0-9]{10,25}$' and channel_id like 'linkedin:%'
      and url ~ '^https://www\.linkedin\.com/feed/update/urn:li:activity:[0-9]{10,25}/$' and post_text is not null and length(post_text) between 1 and 5000 and is_short is not true)
  );

-- A scheduled input is written before requesting a paid run. The same daily
-- slot cannot start twice, and at most one social run can await settlement.
create table public.pipeline_social_runs (
  platform text not null check (platform in ('instagram', 'linkedin')),
  check_date date not null,
  channel_ids text[] not null check (cardinality(channel_ids) between 1 and 20),
  since_at timestamptz not null,
  started_at timestamptz not null,
  max_charge_usd numeric(10,4) not null check (max_charge_usd > 0 and max_charge_usd <= 1),
  run_id text unique check (run_id ~ '^[A-Za-z0-9]{8,40}$'),
  processed_at timestamptz,
  primary key (platform, check_date)
);
create unique index pipeline_social_runs_active on public.pipeline_social_runs ((true)) where processed_at is null;
alter table public.pipeline_social_runs enable row level security;
revoke all on public.pipeline_social_runs from public, anon, authenticated;
grant select, insert, update on public.pipeline_social_runs to service_role;

commit;

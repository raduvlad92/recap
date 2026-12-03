begin;

-- Converting NEW to JSONB in a BEFORE trigger materializes its large values.
-- Leave source evidence untouched during routine state changes.
create or replace function public.admin_analysis_review_validate() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare a public.reader_source_updates;
begin
  if tg_op = 'UPDATE' then
    if old.status <> 'pending'
      and (new.status, new.resolved, new.resolved_by) is distinct from (old.status, old.resolved, old.resolved_by) then
      raise exception 'Review already decided' using errcode = 'PT409';
    end if;
    new.updated_at := greatest(clock_timestamp(), old.updated_at + interval '1 microsecond');
    return new;
  end if;

  select * into a from public.reader_source_updates where user_id = new.user_id and id = new.update_id;
  if a.id is null or a.source_id is distinct from new.source_id then
    raise exception 'Review source is unavailable' using errcode = 'PT409';
  end if;
  if new.status <> 'pending' or new.resolved is not null or new.resolved_by is not null then
    raise exception 'New reviews must be pending' using errcode = 'PT400';
  end if;
  if new.source_snapshot is not null and (jsonb_typeof(new.source_snapshot->'content') is distinct from 'string'
    or encode(sha256(convert_to(new.source_snapshot->>'content', 'UTF8')), 'hex') is distinct from new.content_hash) then
    raise exception 'Exact original source snapshot is required' using errcode = 'PT400';
  end if;
  new.annotation_snapshot := case when new.kind = 'recap'
    then jsonb_build_object('videoHighlights', a.record->'videoHighlights', 'videoSummary', a.record->'videoSummary')
    else '{}'::jsonb end;
  new.created_at := clock_timestamp();
  new.updated_at := new.created_at;
  return new;
end;
$$;

create or replace function public.automatic_content_immutable() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_table_name = 'automatic_content_policies' then
    if new.user_id is distinct from old.user_id or new.starts_at is distinct from old.starts_at
      or new.created_at is distinct from old.created_at then
      raise exception 'Automatic collection cutoff is immutable' using errcode = 'PT409';
    end if;
  elsif old.session_id is not null and new.session_id is distinct from old.session_id then
    raise exception 'Automatic source evidence and session are immutable' using errcode = 'PT409';
  end if;
  new.updated_at := greatest(clock_timestamp(), old.updated_at + interval '1 microsecond');
  return new;
end;
$$;

create function recap_internal.guard_analysis_evidence_update() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare mutable_columns text[] := tg_argv[2:];
begin
  -- The column-specific triggers only fire for UPDATEs targeting evidence.
  -- Keep allowing equal-value assignments while rejecting changed evidence.
  if (to_jsonb(new) - mutable_columns) is distinct from (to_jsonb(old) - mutable_columns) then
    raise exception using errcode = tg_argv[0], message = tg_argv[1];
  end if;
  return new;
end;
$$;
revoke all on function recap_internal.guard_analysis_evidence_update() from public, anon, authenticated, service_role;

create trigger admin_analysis_review_evidence_immutable
  before update of id, user_id, update_id, source_id, content_hash, kind, dedupe_key,
    source_snapshot, annotation_snapshot, proposal, reason, provenance, job_id, created_at
  on public.admin_analysis_reviews for each row execute function recap_internal.guard_analysis_evidence_update(
    'PT400', 'Original review evidence is immutable',
    'status', 'resolved', 'resolved_by', 'updated_at', 'legacy_keyword_review_id'
  );

create trigger automatic_content_task_evidence_immutable
  before update of id, user_id, update_id, source_id, content_hash, source_revision,
    source_fingerprint, source_snapshot, task, created_at
  on public.automatic_content_tasks for each row execute function recap_internal.guard_analysis_evidence_update(
    'PT409', 'Automatic source evidence and session are immutable',
    'state', 'session_id', 'lease_token', 'lease_until', 'lease_claims', 'review_count', 'error_code', 'updated_at'
  );

-- These two tables always use user_id and reject all writes for deleted
-- owners. Preserve both owner locks and the same rejection without expanding
-- the whole row in the generic account fence.
create function recap_internal.fence_analysis_account_write() returns trigger
language plpgsql security definer set search_path='' as $$
declare old_owner text;
begin
  if tg_op='UPDATE' then old_owner:=old.user_id; end if;
  perform recap_internal.lock_account_writer(old_owner);
  if new.user_id is distinct from old_owner then
    perform recap_internal.lock_account_writer(new.user_id);
  end if;
  if exists(select 1 from recap_internal.account_deletions where user_id in (new.user_id,old_owner)) then
    raise exception 'Account deletion requested' using errcode='PT403';
  end if;
  return new;
end
$$;
revoke all on function recap_internal.fence_analysis_account_write() from public,anon,authenticated,service_role;

drop trigger zz_account_write_fence on public.admin_analysis_reviews;
create trigger zz_account_write_fence before insert or update on public.admin_analysis_reviews
  for each row execute function recap_internal.fence_analysis_account_write();
drop trigger zz_account_write_fence on public.automatic_content_tasks;
create trigger zz_account_write_fence before insert or update on public.automatic_content_tasks
  for each row execute function recap_internal.fence_analysis_account_write();

commit;

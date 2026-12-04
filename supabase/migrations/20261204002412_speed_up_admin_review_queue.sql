begin;

-- A queue listing only needs two fields from the immutable, often large snapshot.
create table public.admin_analysis_review_source_labels (
  review_id uuid primary key references public.admin_analysis_reviews(id) on delete cascade,
  title text,
  url text
);
alter table public.admin_analysis_review_source_labels enable row level security;
revoke all on public.admin_analysis_review_source_labels from public, anon, authenticated, service_role;
grant select on public.admin_analysis_review_source_labels to service_role;

insert into public.admin_analysis_review_source_labels (review_id, title, url)
select r.id, snapshot.title, snapshot.url
from public.admin_analysis_reviews r
cross join lateral jsonb_to_record(r.source_snapshot) as snapshot(title text, url text)
where r.source_snapshot is not null;

create function public.capture_admin_analysis_review_source_labels()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.admin_analysis_review_source_labels (review_id, title, url)
  select new.id, snapshot.title, snapshot.url
  from pg_catalog.jsonb_to_record(new.source_snapshot) as snapshot(title text, url text);
  return new;
end
$$;
revoke all on function public.capture_admin_analysis_review_source_labels() from public, anon, authenticated, service_role;

create trigger capture_admin_analysis_review_source_labels
after insert on public.admin_analysis_reviews for each row
when (new.source_snapshot is not null)
execute function public.capture_admin_analysis_review_source_labels();

-- Pick up reviews inserted while the first projection was running.
with missing as materialized (
  select r.id, r.source_snapshot
  from public.admin_analysis_reviews r
  where r.source_snapshot is not null
    and not exists (select 1 from public.admin_analysis_review_source_labels labels where labels.review_id = r.id)
)
insert into public.admin_analysis_review_source_labels (review_id, title, url)
select r.id, snapshot.title, snapshot.url
from missing r
cross join lateral jsonb_to_record(r.source_snapshot) as snapshot(title text, url text);

create or replace view public.admin_analysis_review_queue with (security_invoker = true) as
with decided_legacy_labels as materialized (
  select user_id, update_id, content_hash, normalized_label as label
  from public.admin_keyword_reviews
  where status <> 'pending'
  union all
  select user_id, update_id, content_hash, public.keyword_review_label_key(resolved_label)
  from public.admin_keyword_reviews
  where status = 'approved'
)
select r.id, 'analysis'::text as origin, r.kind, r.status, r.proposal, r.reason,
  r.updated_at, r.created_at,
  coalesce(snapshot.title, a.record->>'title', '') as source_title,
  coalesce(snapshot.url, a.record->>'url', '') as source_url
from public.admin_analysis_reviews r
join public.reader_source_updates a on (a.user_id, a.id) = (r.user_id, r.update_id)
left join public.admin_analysis_review_source_labels snapshot on snapshot.review_id = r.id
where not (r.status = 'pending' and r.kind = 'keyword' and exists (
  select 1 from decided_legacy_labels legacy
  where (legacy.user_id, legacy.update_id, legacy.content_hash, legacy.label) =
    (r.user_id, r.update_id, r.content_hash, public.keyword_review_label_key(r.proposal->>'label'))
))
union all
select q.id, 'legacy_keyword'::text, 'keyword'::text, q.status,
  jsonb_build_object('label', q.label, 'kind', q.kind), q.reason,
  q.updated_at, q.created_at, q.update_title, q.update_url
from public.admin_keyword_reviews q
where not exists (
  select 1 from public.admin_analysis_reviews r where r.legacy_keyword_review_id = q.id
) and not exists (
  select 1 from public.admin_analysis_reviews r
  where (r.user_id, r.update_id, r.content_hash) = (q.user_id, q.update_id, q.content_hash)
    and r.kind = 'keyword' and (q.status = 'pending' or r.status <> 'pending')
    and (public.keyword_review_label_key(r.proposal->>'label') = q.normalized_label
      or (q.status = 'approved' and public.keyword_review_label_key(r.proposal->>'label') =
        public.keyword_review_label_key(q.resolved_label)))
);

commit;

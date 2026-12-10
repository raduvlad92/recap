begin;

-- Why a borderline verdict was decided without the owner. Null for the owner's own decisions.
-- The checker writes 'expired, low confidence' together with owner_decision 'reject' when nobody
-- decided an item within its time limit, or the queue went over its cap. Such an item is never
-- published and stays here as history. Additive: existing rows and views are unchanged.
alter table public.pipeline_verdicts
  add column decision_reason text,
  add constraint pipeline_verdicts_decision_reason_check
    check (decision_reason is null or (owner_decision is not null and length(decision_reason) between 1 and 200));

commit;

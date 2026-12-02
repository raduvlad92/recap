# Recurring YouTube pilot operations · December 2, 2026

## Release and activation

[PR #77](https://github.com/raduvlad92/recap/pull/77) merged as `c1d7578269e3a2eec75ad8e307ec6c413d87e310`. The branch verification passed at `813aa760149296d4499887a4d1dfae44d184b206`. The push did not start a matching run in the ten-minute observation window. The single authorized main dispatch started at 17:20:58 UTC and passed. GitHub recorded checkpoint `143649101629` complete at 17:32:28 UTC, with no pending step or error. Public health served the expected release in active mode. The database independently matched unpaused epoch 14 and the completed revision, with zero queued or running work. [Branch verification](https://github.com/raduvlad92/recap/actions/runs/46931133378) · [Main deployment](https://github.com/raduvlad92/recap/actions/runs/46932945657)

| Setting | Before activation | After activation |
| --- | --- | --- |
| Pilot `recurring` | `false` | `true` |
| Pilot release and epoch | `5487caa36ac5b3ef63916a42e5a5b31a06c03703`, 13 | `c1d7578269e3a2eec75ad8e307ec6c413d87e310`, 14 |
| Serving revision | `c7bf70c7-ba57-4229-9ec8-1b893be8cce6` | `0354e418-268f-4048-aac6-a7713e2e1c67` |
| Proof day retained | December 1 UTC | December 1 UTC |
| Pilot channels | TechLinked, ShortCircuit, GamersNexus | TechLinked, ShortCircuit, GamersNexus |
| Reader daily and lifetime ceilings | $0.20 and $3.50 | $0.20 and $3.50 |
| Shared stop and cap | $18.00 and $20.00 | $18.00 and $20.00 |
| Pilot envelope | $2.50 held | Same $2.50 envelope and two settled children |

The guarded activation committed at 17:33:14 UTC. An independent read at 17:33:32 UTC confirmed the recurring row on the serving epoch, active processing and zero December 2 pilot reservations. December provider spend was **$0.15 settled** ($0.145110860) with **$7.30 committed** ($7.295638051) and no refusal. The deployment and configuration change incurred **$0.00** in Apify or OpenRouter charges.

## Applied transaction

The stored reader identity and envelope are resolved by the guarded singleton. The transaction preserves the existing ledger and changes only the checked hosting revision and pilot scope.

<details>
<summary>Exact SQL applied to activate recurring collection</summary>

```sql
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $activate$
DECLARE
  c public.hosting_runtime_control;
  s recap_internal.hourly_youtube_pilot;
  expected_release text := 'c1d7578269e3a2eec75ad8e307ec6c413d87e310';
  expected_epoch bigint := 14;
  expected_revision uuid := 'c7bf70c7-ba57-4229-9ec8-1b893be8cce6';
  pause_revision uuid := 'c37a0646-aeb6-48cf-a0f9-bc58ac97b366';
  resume_revision uuid := '0354e418-268f-4048-aac6-a7713e2e1c67';
  expected_previous_release text := '5487caa36ac5b3ef63916a42e5a5b31a06c03703';
  expected_previous_epoch bigint := 13;
  expected_previous_recurring boolean := false;
  reviewed_channels text[] := ARRAY['UCdBK94H6oZT2Q7l0-b0xmMg','UCeeFfhMcJa1kjtfZAGskOCA','UChIs72whgZI9w6d6FhwGGHA'];
  monthly jsonb;
BEGIN
  SELECT * INTO STRICT c FROM public.hosting_runtime_control WHERE singleton FOR UPDATE;
  SELECT * INTO STRICT s FROM recap_internal.hourly_youtube_pilot WHERE singleton;
  IF c.owner <> 'cloudflare' OR c.paused OR NOT c.old_host_fenced
    OR (c.release, c.epoch, c.release_revision) IS DISTINCT FROM (expected_release,expected_epoch,expected_revision)
    OR (s.release,s.epoch,s.recurring,s.proof_day,s.channel_ids) IS DISTINCT FROM
         (expected_previous_release,expected_previous_epoch,expected_previous_recurring,DATE '2026-12-01',reviewed_channels)
    OR EXISTS(SELECT 1 FROM public.hosting_work WHERE state IN ('queued','running'))
    OR EXISTS(SELECT 1 FROM public.reader_collection_provider_jobs WHERE state IN ('launch_claimed','running'))
    THEN RAISE EXCEPTION 'Serving control or exact pilot before image changed'; END IF;
  monthly := public.read_monthly_provider_budget();
  IF (monthly->>'limitUsd')::numeric IS DISTINCT FROM 20
    OR (monthly->>'operatingLimitUsd')::numeric IS DISTINCT FROM 18
    OR (monthly->>'paused')::boolean IS DISTINCT FROM false
    OR NOT EXISTS(SELECT 1 FROM public.collection_budget_reservations r
      WHERE r.id=s.envelope_id AND r.request_key='hourly.youtube-tech-pilot.v1'
      AND r.kind='envelope' AND r.state='held' AND r.maximum_usd=2.50)
    THEN RAISE EXCEPTION 'Checked provider capacity is unavailable'; END IF;
  PERFORM public.quiesce_hosting_release_checked(c.epoch,c.release,c.release_revision,pause_revision);
  PERFORM public.restore_hourly_youtube_pilot_checked(c.epoch,c.release,pause_revision,resume_revision,s.reader_id,reviewed_channels,true,s.proof_day);
  IF NOT EXISTS(SELECT 1 FROM public.hosting_runtime_control
    WHERE singleton AND NOT paused AND release_revision=resume_revision AND release=expected_release AND epoch=expected_epoch)
    OR NOT EXISTS(SELECT 1 FROM recap_internal.hourly_youtube_pilot p
    WHERE p.singleton AND p.recurring AND p.envelope_id=s.envelope_id AND p.proof_day=s.proof_day
    AND p.channel_ids=reviewed_channels AND p.reader_id=s.reader_id AND p.release=expected_release AND p.epoch=expected_epoch)
    THEN RAISE EXCEPTION 'Recurring scope or serving control did not match'; END IF;
END
$activate$;
SELECT now() as_of,public.read_hosting_release_status() hosting,public.read_hourly_youtube_pilot()-'readerId' as pilot,public.read_monthly_provider_budget() budget; COMMIT;
```

</details>

## Tested revert

Disposable PostgreSQL 17 passed the exact activation and revert. The production rollback rehearsal verified the same activation, observed `recurring=true`, then reverted one row and observed `recurring=false` before rolling the transaction back. The next production transaction found the original before image and committed activation. The revert leaves the pilot attached to the serving release with its expired proof day, so only existing work can be reconciled. It requires the exact recorded live revision and a drained queue. A later serving revision requires a fresh scoped statement.

<details>
<summary>Exact SQL tested to stop recurring admissions on this revision</summary>

```sql
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $revert$
DECLARE
  c public.hosting_runtime_control;
  affected int;
BEGIN
  SELECT * INTO STRICT c FROM public.hosting_runtime_control WHERE singleton FOR UPDATE;
  IF c.owner <> 'cloudflare' OR c.paused OR NOT c.old_host_fenced
    OR (c.release,c.epoch,c.release_revision) IS DISTINCT FROM
         ('c1d7578269e3a2eec75ad8e307ec6c413d87e310'::text,14::bigint,'0354e418-268f-4048-aac6-a7713e2e1c67'::uuid)
    OR EXISTS(SELECT 1 FROM public.hosting_work WHERE state IN ('queued','running'))
    OR EXISTS(SELECT 1 FROM public.reader_collection_provider_jobs WHERE state IN ('launch_claimed','running'))
    THEN RAISE EXCEPTION 'Serving control or active work prevents pilot revert'; END IF;
  UPDATE recap_internal.hourly_youtube_pilot
  SET recurring=false
  WHERE singleton AND recurring AND proof_day=DATE '2026-12-01' AND release=c.release AND epoch=c.epoch
    AND channel_ids=ARRAY['UCdBK94H6oZT2Q7l0-b0xmMg','UCeeFfhMcJa1kjtfZAGskOCA','UChIs72whgZI9w6d6FhwGGHA'];
  GET DIAGNOSTICS affected=ROW_COUNT;
  IF affected<>1 THEN RAISE EXCEPTION 'Exact recurring pilot is not available to revert'; END IF;
END
$revert$;
COMMIT;
```

</details>

## December 2 19:00 UTC launch

The read-only observation at 19:04:24 UTC confirmed the recurring row on active `c1d7578`, epoch 14. Genuine frame `cron:hourly-collection:14:5987460` ran from 19:00:53 to 19:01:39 UTC. All three source checks recorded partial coverage, zero imported rows and one $0.020 reservation each. At readback their application provider jobs were still marked running, with retrieval pending and funds held. No archive row was added in the launch slot and there were zero duplicate canonical video keys.

Authenticated Apify GETs at 19:04:42 UTC matched the three exact runs and build `0.0.340`. They reported success and returned one nonempty SRT track for each listed video.

| Channel | Exact run | Apify finish UTC | Provider-reported USD | Returned video IDs and archive match |
| --- | --- | --- | ---: | --- |
| TechLinked | `vQZBBbn1vCOmoUjfo` | 19:01:53.789 | 0.015900 | `x8bz5FTpo-Q` unseen. `5Ea2LyiryRY` and `MhZzeAMprK8` already captioned. |
| ShortCircuit | `pdfZyPM8aNl6sHrUE` | 19:01:49.737 | 0.015900 | `rowcC_eAUyk`, `NlZjeaI-GaY` and `Q4omv56mTnY` already captioned. |
| GamersNexus | `8JVpppZD9Rx5a9yHa` | 19:02:14.071 | 0.015900 | `qo9NYpDJkSo`, `6UtaGcy2Q2U` and `S_heizZNnrc` already captioned. |

The retained RSS snapshot lists newer TechLinked upload `z2pKbYKWgDs` at December 1 23:30:52 UTC. It was absent from the returned result. The GamersNexus result for `6UtaGcy2Q2U` reported a date-only value, `2026-11-29`. The archive has the exact previously checked time, November 30 00:28:53 UTC. The serving collector requires an exact timestamp for every discovery row, so the 20:00 observation needs to check whether it reports `provider_date_unconfirmed`.

The three Apify run receipts total **$0.05** ($0.047700). The application had settled none of that slot's receipts by 19:04. December ledger spend remained **$0.15 settled** ($0.145110860), with **$7.30 committed**, a $18 operating stop and a $20 hard cap. The readback spent **$0.00**.

## December 2 20:00 UTC reconciliation

Frame `cron:hourly-collection:14:5987472` completed at 20:01:13 UTC on active `c1d7578`, epoch 14. Read-only observations at 20:04:55 UTC found zero running or launch-claimed provider jobs and zero queued or running hosting frames. Each channel reconciled its existing 19:00 run and recorded `already_attempted_today`. Apify GETs at 20:05:21 UTC independently reconfirmed all three terminal receipts.

| Channel | Run reconciled | Settled USD | New timed transcripts | Result |
| --- | --- | ---: | ---: | --- |
| TechLinked | `vQZBBbn1vCOmoUjfo` | 0.015900 | 1 | `x8bz5FTpo-Q`, 247 cues, regular video. Two other returned videos were already present. Newer RSS upload `z2pKbYKWgDs` remained missing. |
| ShortCircuit | `pdfZyPM8aNl6sHrUE` | 0.015900 | 0 | All three returned videos were already captioned in the archive. |
| GamersNexus | `8JVpppZD9Rx5a9yHa` | 0.015900 | 0 | The exact-date validator withheld the whole result with `provider_date_unconfirmed`. The Actor and fee settled. Content stays pending. |

No duplicate canonical video keys or repeat launches were observed. The cycle settled **$0.05** ($0.047700). December ledger spend was **$0.19 settled** ($0.192810860), including $0.090100 Apify and $0.102710860 OpenRouter, with **$7.30 committed**, a $18 operating stop and a $20 hard cap. The readback spent **$0.00**. The PM received the completed reconciliation and no-active-run evidence before the #76 merge window.

## December 2 reattachment after #76

[PR #76](https://github.com/raduvlad92/recap/pull/76) served `e14f6eb2383926301c622957c961bf33f626dd9c` with completed checkpoint `143749502789`, active health and unpaused epoch 15. The read-only before image at 20:17:26 UTC had zero queued hosting work or active provider jobs. The recurring pilot still referenced `c1d7578`, epoch 14. It kept the three reviewed channels, the expired December 1 proof day and the existing $2.50 envelope.

The checked write committed at 20:17:47 UTC. The independent read at 20:17:54 UTC confirmed the recurring row on `e14f6eb`, epoch 15, with serving revision `e366891f-946b-4066-8444-65e98e358131`, active processing and the same envelope with five children. The rolled-back rehearsal executed the exact write and then observed `recurring=false` after the scoped revert. The committed write incurred **$0.00**. December provider spend remained **$0.19 settled** and **$7.30 committed**, against the $18 stop and $20 hard cap. [Main deployment](https://github.com/raduvlad92/recap/actions/runs/46959401747)

<details>
<summary>Exact SQL applied to reattach the recurring pilot</summary>

```sql
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $activate$
DECLARE
  c public.hosting_runtime_control;
  s recap_internal.hourly_youtube_pilot;
  expected_release text := 'e14f6eb2383926301c622957c961bf33f626dd9c';
  expected_epoch bigint := 15;
  expected_revision uuid := '13c62494-a5a4-4ba0-b97c-e82feca5893c';
  pause_revision uuid := '859f5ab1-18c5-4bf1-9960-3c7a5384abaa';
  resume_revision uuid := 'e366891f-946b-4066-8444-65e98e358131';
  expected_previous_release text := 'c1d7578269e3a2eec75ad8e307ec6c413d87e310';
  expected_previous_epoch bigint := 14;
  expected_previous_recurring boolean := true;
  reviewed_channels text[] := ARRAY['UCdBK94H6oZT2Q7l0-b0xmMg','UCeeFfhMcJa1kjtfZAGskOCA','UChIs72whgZI9w6d6FhwGGHA'];
  monthly jsonb;
BEGIN
  SELECT * INTO STRICT c FROM public.hosting_runtime_control WHERE singleton FOR UPDATE;
  SELECT * INTO STRICT s FROM recap_internal.hourly_youtube_pilot WHERE singleton;
  IF c.owner <> 'cloudflare' OR c.paused OR NOT c.old_host_fenced
    OR (c.release, c.epoch, c.release_revision) IS DISTINCT FROM (expected_release,expected_epoch,expected_revision)
    OR (s.release,s.epoch,s.recurring,s.proof_day,s.channel_ids) IS DISTINCT FROM
         (expected_previous_release,expected_previous_epoch,expected_previous_recurring,DATE '2026-12-01',reviewed_channels)
    OR EXISTS(SELECT 1 FROM public.hosting_work WHERE state IN ('queued','running'))
    OR EXISTS(SELECT 1 FROM public.reader_collection_provider_jobs WHERE state IN ('launch_claimed','running'))
    THEN RAISE EXCEPTION 'Serving control or exact pilot before image changed'; END IF;
  monthly := public.read_monthly_provider_budget();
  IF (monthly->>'limitUsd')::numeric IS DISTINCT FROM 20
    OR (monthly->>'operatingLimitUsd')::numeric IS DISTINCT FROM 18
    OR (monthly->>'paused')::boolean IS DISTINCT FROM false
    OR NOT EXISTS(SELECT 1 FROM public.collection_budget_reservations r
      WHERE r.id=s.envelope_id AND r.request_key='hourly.youtube-tech-pilot.v1'
      AND r.kind='envelope' AND r.state='held' AND r.maximum_usd=2.50)
    THEN RAISE EXCEPTION 'Checked provider capacity is unavailable'; END IF;
  PERFORM public.quiesce_hosting_release_checked(c.epoch,c.release,c.release_revision,pause_revision);
  PERFORM public.restore_hourly_youtube_pilot_checked(c.epoch,c.release,pause_revision,resume_revision,s.reader_id,reviewed_channels,true,s.proof_day);
  IF NOT EXISTS(SELECT 1 FROM public.hosting_runtime_control
    WHERE singleton AND NOT paused AND release_revision=resume_revision AND release=expected_release AND epoch=expected_epoch)
    OR NOT EXISTS(SELECT 1 FROM recap_internal.hourly_youtube_pilot p
    WHERE p.singleton AND p.recurring AND p.envelope_id=s.envelope_id AND p.proof_day=s.proof_day
    AND p.channel_ids=reviewed_channels AND p.reader_id=s.reader_id AND p.release=expected_release AND p.epoch=expected_epoch)
    THEN RAISE EXCEPTION 'Recurring scope or serving control did not match'; END IF;
END
$activate$;
SELECT now() as_of,public.read_hosting_release_status() hosting,public.read_hourly_youtube_pilot()-'readerId' as pilot,public.read_monthly_provider_budget() budget; COMMIT;
```

</details>

<details>
<summary>Exact revert tested on epoch 15</summary>

```sql
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='10s';
DO $revert$
DECLARE
  c public.hosting_runtime_control;
  affected int;
BEGIN
  SELECT * INTO STRICT c FROM public.hosting_runtime_control WHERE singleton FOR UPDATE;
  IF c.owner <> 'cloudflare' OR c.paused OR NOT c.old_host_fenced
    OR (c.release,c.epoch,c.release_revision) IS DISTINCT FROM
         ('e14f6eb2383926301c622957c961bf33f626dd9c'::text,15::bigint,'e366891f-946b-4066-8444-65e98e358131'::uuid)
    OR EXISTS(SELECT 1 FROM public.hosting_work WHERE state IN ('queued','running'))
    OR EXISTS(SELECT 1 FROM public.reader_collection_provider_jobs WHERE state IN ('launch_claimed','running'))
    THEN RAISE EXCEPTION 'Serving control or active work prevents pilot revert'; END IF;
  UPDATE recap_internal.hourly_youtube_pilot
  SET recurring=false
  WHERE singleton AND recurring AND proof_day=DATE '2026-12-01' AND release=c.release AND epoch=c.epoch
    AND channel_ids=ARRAY['UCdBK94H6oZT2Q7l0-b0xmMg','UCeeFfhMcJa1kjtfZAGskOCA','UChIs72whgZI9w6d6FhwGGHA'];
  GET DIAGNOSTICS affected=ROW_COUNT;
  IF affected<>1 THEN RAISE EXCEPTION 'Exact recurring pilot is not available to revert'; END IF;
END
$revert$;
COMMIT;
```

</details>

## Scheduled acceptance and next release

- Submit both Flow 3 corrections together. Select due upload identities from the validated RSS feed within the current caps, and confine a date rejection to the affected provider row. The PM plans this release after the December 3 07:00 UTC readback and before 18:30 UTC.
- The next daily launch is December 3 at 19:00 UTC. Repeat checked reattachment after [PR #78](https://github.com/raduvlad92/recap/pull/78) and the Flow 3 patch when the PM schedules those releases.
- After the Flow 4 generation fix, make checked release restoration carry an already-active recurring scope forward across epochs. Flow 9's 72-hour observation requires collection to survive a release without an operator step.

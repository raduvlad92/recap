# Owner daily recap pilot · 2 December 2026

The owner’s saved cutoff is **08:00 Europe/Berlin** (07:00 UTC in December). The existing five-minute Jobs trigger will assemble a private recap from saved, explicitly approved findings. It uses no Apify, OpenRouter or email calls. Any separately scheduled collection or analysis has its own costs.

The recap and its All updates appendix use the original publication time. They include only items published within 72 hours of the cutoff and on or after the switch-on boundary. The reader’s history, library and dated All updates retain older items.

## Production preflight

Read-only Supabase transactions and native Cloudflare GETs between 16:39 and 16:45 UTC on 2 December established the baseline.

| Check | Observation |
| --- | --- |
| Serving | Both Workers were at 100% on `5487caa36ac5b3ef63916a42e5a5b31a06c03703`. Supabase reported epoch 13, active Cloudflare ownership, and the old host fenced. |
| HTTP drain | No queued, running or expired-running work. Six retained HTTP frames were uncertain. There were no expired HTTP leases. |
| HTTP fix | PR #74 included commit `68c9234`, whose migration, controller, and test files match PR #42. The production journal includes `20261125181000`. Rebasing #42 onto `ad22cdf` produced an empty patch after retaining main’s documentation. Local PostgreSQL 17 and release tests passed (101). |
| Why delivery stopped | Both serving Workers had `DAILY_BRIEFING_ENABLED=false`. Jobs already had `0 * * * *` and `*/5 * * * *`; the worker authentication binding was present. The database control and one reader schedule were enabled. No daily frame existed in epoch 13. |
| Owner scope | The private, operator-enrolled YouTube pilot matched the sole enabled daily schedule. Its latest job and snapshot were for 13 November at 07:00 UTC. All 13 retained snapshots were awaiting review. |
| Approval and coverage | For the 2 December cutoff, all 39 followed sources had zero eligible approved findings. There were also zero retained approved recap reviews across those source IDs at readback. The cutoff had 47 pending and two missing-content updates. Coverage was 0/39 checked, three partial, 18 blocked and 18 unknown. |

[HTTP expiry PR](https://github.com/raduvlad92/recap/pull/42) · [Release carrying the fix](https://github.com/raduvlad92/recap/pull/74) · [Serving deployment](https://github.com/raduvlad92/recap/actions/runs/46702781301)

## Checked activation

1. The PM releases after the revision-bound analysis proof has its terminal receipt. Reconfirm that no **Verify and deploy Cloudflare** run is queued or running and that the operator pilot still matches the single enabled daily reader. Coordinate the hourly pilot’s checked restoration for the new epoch with lane TA.
2. The approved migration path must verify the backup, rehearse and journal `20261202164215_owner_daily_briefing_pilot.sql` at SHA-256 `23551e6bb7284af87b1a66623cac76fcb71842a8593c66ec90f3e38dd2355595` before the checked deploy. It copies the existing reader enrollment once into a private daily pilot row. Missing enrollment fails closed. The new start time excludes pre-enrollment cutoffs and provides the publication floor when it falls within the last 72 hours. The migration keeps existing control, snapshot history and the reader’s time and timezone.
3. The active artifact requests the daily briefing flag on both Workers. The checked controller verifies the previous flag at preflight, then verifies the requested value after promoting both versions. Existing cron and consumer settings and the other execution flags are carried forward.
4. Read back the applied migration, one enrolled enabled reader, exact active SHA and epoch, both serving flags, and the Jobs cron and consumer. At the first full natural cutoff after activation, allow 15 minutes, then inspect the native frame, its matching exact reader/date job and snapshot, publication state, and citations. Repeat at each of the next two cutoffs. Do not trigger a manual run or change the reader’s schedule.

The checked release can request the flag off by setting the active artifact’s `ownerDailyBriefing` value to false. An authorized operator can also stop new claims with the existing daily database control. Preserve the migration journal and saved history.

## Cutoff results

| Local date and cutoff | Native frame and epoch | Reader snapshot and coverage | Usefulness |
| --- | --- | --- | --- |
| Pending first cutoff after checked activation | — | — | — |

Use the native five-minute frame key and processing timestamps, the enrolled reader’s exact logical date and cutoff, and the shared job/snapshot ID when recording each result. A quiet day needs at least one followed source, complete checks, and zero updates. Awaiting-review and failed snapshots remain visible with their source coverage and no publication timestamp. A ready or partial published recap needs source-bound evidence and original links for each of its one to five topics. Record missing or late dates explicitly.

Flow 9’s 72-hour observation begins when lane TA’s flows 3 and 4 are live. An awaiting-review or failed snapshot proves transport only if the scheduled frame and snapshot match and meet the deadline. The prior [#60 plan](https://github.com/raduvlad92/recap/pull/60) contains the separate paid-scope assumptions. This pilot does not require that paid scope for delivery.

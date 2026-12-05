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

## Live activation and pre-cutoff check

On 2 December at 20:10:27 UTC, the encrypted database backup fully decoded with `pg_restore`. The authorized migration committed once at 20:10:29 UTC. Readback matched the approved journal digest, installed the 72-hour floor, and found one RLS-protected owner enrollment starting at 20:10:29 UTC.

At 20:16 UTC, both serving Workers were at 100% on `e14f6eb` with daily briefing enabled. The native checkpoint `143749502789` completed and matched unpaused epoch 15. TA later read back the reattached recurring three-channel collection scope on the same release and epoch. [Deployment](https://github.com/raduvlad92/recap/actions/runs/46959401747) · [Collection receipts](https://github.com/raduvlad92/recap/pull/79)

At 21:05:50 UTC, nine native five-minute briefing frames had completed, with zero uncertain or in-flight frames. The owner remained scheduled for 08:00 Europe/Berlin. The read-only input at that instant had zero eligible updates and approved findings, and zero of 39 sources fully checked. This was an early read of input and scheduler activity. The first cutoff was still due at 07:00 UTC on 3 December.

## Cutoff results

| Local date and cutoff | Native frame and epoch | Reader snapshot and coverage | Usefulness |
| --- | --- | --- | --- |
| 3 December, 08:00 Europe/Berlin | `cron:daily-briefing:15:5987604` completed at 07:00:58.425 UTC on `e14f6eb` | Owner-only snapshot saved at 07:00:58.217 UTC, awaiting review. 0 topics, 0 updates, 0/39 sources fully checked. | On-time delivery. No approved findings or published recap. |
| 4 December, 08:00 Europe/Berlin | `cron:daily-briefing:26:5987892` completed at 07:01:25.237 UTC on `9424b4f` | Owner-only snapshot saved at 07:01:24.886 UTC, awaiting review. 0 topics, 0 topic citations, and 2 original links in All updates. | On-time delivery. Both updates awaited review. |
| 5 December, 08:00 Europe/Berlin | `cron:daily-briefing:29:5988180` completed at 07:01:16.033 UTC on `96068ec` | Owner-only partial snapshot published at 07:01:15.787 UTC. 3 topics, 5 citations, and 3 original update links. | On-time delivery. Two citations came from one unattended publication after the observation began. Three came from the earlier replay. |

### 3 December readback

- Both Workers were at 100% on `e14f6eb` with briefing enabled from their 2 December deployments. The exact 07:00 UTC frame matched unpaused epoch 15. Jobs retained its five-minute trigger.
- The only job and snapshot on the logical date matched the sole enrolled reader, shared the same ID (SHA-256 prefix `e4294f65e13b0938`), and carried the exact 07:00 UTC cutoff. The job was claimed at 07:00:57.676 UTC and finished within the frame. The snapshot had no publication timestamp.
- The saved coverage split was three partial, 18 blocked and 18 unknown. The input held zero updates and approved findings. There were no updates before the 2 December 20:10:29 UTC enrollment floor and no topic citations to check.
- Read-only ledger checks found zero source reservations and model calls during the frame. The briefing incurred $0 in provider fees.

### Owner reader readback

The authenticated Today view displayed **December 3, 2026 · Awaiting review** at both 1440 px and 390 px. The owner API returned HTTP 200 for the saved snapshot. The unpublished snapshot is visible to the owner. The page and briefing panel fit both viewports, including expanded coverage on mobile.

The reader showed **Coverage · 0/39 sources checked · Partial**. The denominator included 21 YouTube sources, 10 X sources, and eight Instagram sources. Expanded coverage exposed the internal values `freshness_check_unavailable` and `provider_channel_outside_scope`. The reader should show **0 of 21 sources fully checked** and **18 not collected for V1**, with plain-language source statuses in the details.

The check used one 240-second owner sign-in ticket under the Mac’s heavy-slot guard. Clerk consumed the single-use ticket, and the isolated QA session was confirmed revoked. The app issued zero write requests during the readback. The screenshots are cropped to the recap panel.

![Owner recap at a 1440 px viewport](evidence/owner-recap-awaiting-review-1440-2026-12-03.png)

![Owner recap at a 390 px viewport](evidence/owner-recap-awaiting-review-390-2026-12-03.png)

### Coverage labels after PR #83 deployed

At 09:42 UTC on 3 December, a signed-in owner check on `55bb958` returned HTTP 200 for the same **December 3, 2026 · Awaiting review** snapshot. Both the 1440 px and 390 px views displayed **Coverage · 0 of 21 sources fully checked · Partial · Not collected yet on X or Instagram (18)**. Expanded details showed **Not collected yet** for 10 X and eight Instagram sources, **Collection isn’t enabled for this source** for 18 YouTube sources, and **Partial** for three YouTube sources. The details exposed no internal status codes. [Checked deployment](https://github.com/raduvlad92/recap/actions/runs/47076594612)

With coverage expanded, the page, recap panel, toolbar and coverage box all fit both widths without horizontal overflow. The read-only check used a single-use 240-second owner ticket, confirmed the isolated QA session was revoked, and observed zero app write requests.

### 4 December readback

- Both Workers served `9424b4f` at 100%, with daily briefing enabled. The native checkpoint `144750483824` was complete. At readback, Cloudflare was active and unpaused on epoch 26, health returned HTTP 200, and queued, running and expired-running counts were all zero.
- The natural frame started at 07:00:53.851 UTC. The sole enrolled reader’s job was claimed at 07:01:22.592 UTC and finished within the same frame. The saved snapshot matched the job ID, the 4 December logical date and the exact 07:00 UTC cutoff. It had no publication timestamp or saved failure. The later enrollment floor at 2 December 20:10:29.206 UTC superseded the 72-hour floor of 1 December 07:00 UTC. Both updates met it.
- The saved coverage reported 0 of 39 fully checked sources, comprising three partial and 18 blocked YouTube sources and 18 unknown sources across X and Instagram. Two sources had updates awaiting review. The live owner layout at 1440 px and 390 px was unavailable because an existing signed-in session could not be accessed.
- In the 24 hourly slots ending at 07:00 UTC, 23 completed. The 21:00 UTC slot on 3 December had no frame during the checked release pause. The prior 19:00 UTC pilot archived four transcripts. The post-reset cohort readback found zero unattended drafts. Two regular uploads had drafts from the owner’s manual backfill, and two uploads were held for unknown format with Shorts hidden.

### 5 December readback

- At 07:07:18.301 UTC, the read-only database check matched one enabled, enrolled owner on all three scheduled days. On 5 December the frame was created at 07:00:52.547 UTC and claimed at 07:01:11.977 UTC. The owner job was created at 07:01:15.408 UTC. It finished with the matching logical date and 07:00 UTC cutoff, and the snapshot published at 07:01:15.787 UTC before frame completion at 07:01:16.033 UTC. Both Workers still served `96068ec` at 100% on epoch 29.
- The 72-hour publication floor was 2 December at 07:00 UTC. Owner enrollment at 20:10:29.206 UTC that day set the later floor. All three original updates and all five topic citations met it. No pending, missing-content or omitted updates were recorded.
- All five citations matched an approved finding, the archived content hash, the exact quote, and the original URL. Two came from a transcript archived at 21:01:04 UTC on 4 December and independently checked and published at 21:02:10 UTC within the scheduled analysis frame. The other three came from the 4 December operator replay, including two from a backfill review. The daily frame had no supplier reservations or model calls, and no reminder was queued for the saved recap.
- The snapshot covered 39 followed sources with zero fully checked. It recorded three partially checked YouTube sources, 18 YouTube sources outside the collection pilot, and 18 X and Instagram sources outside the current collection scope. The deployed display rules give **Coverage · 0 of 21 sources fully checked · Partial · Not collected yet on X or Instagram (18)**. That wording was derived from the saved data. A signed-in owner session was unavailable, so the 5 December rendering at 1440 and 390 CSS px remains unverified.
- Scheduled delivery is verified on 3, 4 and 5 December. The first two snapshots were awaiting review. The third published useful cited findings with partial source coverage. At this checkpoint, 19 of 19 elapsed hourly slots had completed, with one new transcript archived during the observation. The 72-hour observation remains open.

## Acceptance and observation

Use the native five-minute frame key and processing timestamps, the enrolled reader’s exact logical date and cutoff, and the shared job/snapshot ID when recording each result. A quiet day needs at least one followed source, complete checks, and zero updates. Awaiting-review and failed snapshots remain visible with their source coverage and no publication timestamp. A ready or partial published recap needs source-bound evidence and original links for each of its one to five topics. Record missing or late dates explicitly.

The Flow 9 observation began at 12:57:24.088968 UTC on 4 December, when `96068ec` carried the recurring pilot scope and budget envelope forward on epoch 29. The 72-hour threshold is 12:57:24.088968 UTC on 7 December. During the 5 December readback the site returned HTTP 200 and the pipeline self-check still showed degraded coverage. The prior [#60 plan](https://github.com/raduvlad92/recap/pull/60) contains the separate paid-scope assumptions.

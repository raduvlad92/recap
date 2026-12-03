# Reader source preview and draft review release

2 December 2026. Base `ad22cdf`. The production serving release was `5487caa36ac5b3ef63916a42e5a5b31a06c03703`, active at epoch 13, with the old host fenced. The PM controls the release freeze, migration apply and merge. The lane incurred $0 in supplier spend.

## PR triage

| PR | Disposition |
| --- | --- |
| #20 | Guarded reader migration builder and tests are on main. Closed. |
| #23 | Hosted CI restoration and evidence are on main. Closed. |
| #35 | Adds provider route preflight, private diagnostics and finite metadata admission. Kept for the collection and analysis lane. |
| #44 | Adds the standalone public YouTube format probe for exact video IDs. Kept for the collection lane. |
| #45 | The checked pilot and reviewed allowance are on main through #74. Closed. |
| #47 | Adds the grouped queue and staging. Carried into #78 with the later 250-target limit and keyword policy. |
| #48 | Adds briefing coverage and cutoff provenance. Kept for the briefing lane. |
| #50 | Adds bounded analysis recovery. Carried into #78 with production's generation acknowledgement preserved. |
| #51 | Exact $0.75 analysis-proof wave cap is on main through #74. Closed. |
| #52 | Adds unsaved source preview, scoped coverage and mobile accessibility. Carried into #78. |
| #53 | Adds the 250+21 staged apply handling and bundles earlier PRs. Carried the review handling into #78. |
| #55 | Adds Clerk cutover documentation and a read-only handoff. Kept with the Clerk work. |
| #56 | Adds a read-only 72-hour observation scorer, including lost claims. Carried into #78. |
| #57 | Frozen #46 integration witness is obsolete after #74. Closed. |
| #58 | Adds overdue-hourly retirement while preserving HTTP expiry. Carried into #78. |
| #59 | Adds the November charge-hold reconciliation and evidence. Kept as a separate record. |
| #61 | $18 provider operating stop is on main through #74. Closed. |
| #62 | Adds backlog sampling and draft-quality evidence. Kept as a separate record. |
| #65 | Frozen #46 window is obsolete for the current release. Closed. |
| #67 | Adds the exact-keyword approval policy and individual recap approval. Carried into #78. |

Closed branches were retained. #42, #54 and #60 are outside this lane.

## Typical-day timing

The official feeds returned 5 TechLinked, 5 ShortCircuit and 3 GamersNexus uploads from November 25 through December 1 UTC. The December 1 project audit counted 12 uploads earlier that day. TechLinked's newest feed entry was dated 23:30 UTC December 1. The seven-day rates are 0.71, 0.71 and 0.43 per day, or 1.86 combined. Use a two-video day for this check. [TechLinked RSS](https://www.youtube.com/feeds/videos.xml?channel_id=UCeeFfhMcJa1kjtfZAGskOCA) · [ShortCircuit RSS](https://www.youtube.com/feeds/videos.xml?channel_id=UCdBK94H6oZT2Q7l0-b0xmMg) · [GamersNexus RSS](https://www.youtube.com/feeds/videos.xml?channel_id=UChIs72whgZI9w6d6FhwGGHA) · [December 1 upload audit](TECH-FEED-RECOVERY-2026-12-01.md)

The encrypted #74 archive verified against its recorded ciphertext SHA-256 and restored to socket-only disposable PostgreSQL 17. The restored November 25 replay matched production's 3,406 pending drafts, including 97 recaps. Across the 93-video replay denominator, the mean was 36.6 drafts per video, with 30.0 eligible for a shortcut and 6.7 requiring separate treatment. At two videos the estimate is about 73 drafts, with 60 shortcut and 13 non-shortcut. Volume varies by channel and transcript.

A 1440 px headless run used two intact videos from different source IDs, chosen by closeness to the estimated total and individual workload. The sample had **71 drafts**, **58 exact-cited keyword approvals** and **13 individual decisions**, including **two recaps**. It called the grouped and decision PostgreSQL functions against the isolated restore. The script took **1.36 seconds** for the bulk step and **3.55 seconds** total, including one individual recap approval and one individual recap rejection. A database count confirmed zero pending rows in the sample. This leaves **23.0 seconds per individual draft** in a five-minute budget after the measured bulk step. This is scripted workflow timing. Human evidence-reading and decision time remain unmeasured.

## Backlog options for the owner

The read-only production preflight found **4,240 pending**, with **3,406** from November 25 and **834** from other dates. The replay has 2,725 exact-cited keywords, 62 empty terminal failures, 539 other keywords and 80 nonempty recaps.

| Option | Effect |
| --- | --- |
| Use the shortcuts | Approve 2,725 exact-cited keywords and reject 62 empty drafts. Keep 619 from November 25 and 834 from other dates pending, for 1,453 total. |
| Preserve the November 25 remainder outside the active queue | Apply the same 2,787 shortcut decisions and move the 619 remaining November 25 drafts into a searchable archive. Keep the 834 other drafts pending. This needs an archive feature and an owner decision. |
| Review the full backlog | Keep all 4,240 pending until the owner decides them. Every recap approval stays individual. |

An exact-cited-only keyword policy could have avoided up to **539 of 619** non-shortcut rows in the replay, or **5.8 per replay video**. Under the same mix, a typical two-video day would have about **12 fewer keyword reviews** and **two nonempty recaps** still needing individual review. Some held keyword labels may be useful after a human edit. TA owns any generation policy change.

## Migrations and readback

Release order is #77, #76, then #78. Both #78 versions follow #76's `20261202164215` migration. The SQL bodies and reviewed SHA-256 values are unchanged. If #78 misses the December 2 21:00–22:30 UTC slot, the December 3 slot starts after the 07:00 UTC cutoff readback and ends before 18:30 UTC. Keep 18:30–20:15 UTC clear for the pilot.

| Order | Migration | SHA-256 |
| --- | --- | --- |
| 1 | `20261202171335_admin_video_review_batches.sql` | `8725977ba9a4d6246861a0e319f4883e6f73d1f98801398b0d6f646f3ca0cb16` |
| 2 | `20261202171336_expire_queued_hourly_cron_slots.sql` | `0b818e18a2301f57b3b22a063f64015053e80947ade627c37e6fec9835a99ba7` |

The production preflight at 16:41 UTC ran inside `BEGIN READ ONLY` and returned `transaction_read_only=on`. The journal ended at `20261126034741`. All three review relations existed. The individual review RPC was service-role-only, and the batch RPC was absent. The HTTP retirement helper existed. The installed `begin_hosting_work` definition SHA-256 was `b117d70d05fd42c19da245ce3dfd44ced3616d9f5294852e21b20434f0007c89`. The serving release had 23 completed frames and zero queued overdue unleased hourly rows. The new retirement rule addresses future lost deliveries.

The migrations install functions without backfilling data. The review migration places keyword policy and the batch RPC in the same transaction. The batch rechecks saved content and its review revision under the same lock order as an individual decision. It refuses approval of a recap. The hourly migration retains the existing HTTP guards and leaves expired slot receipts in the ledger.

1. After the PM lifts the freeze, confirm the exact head, the branch's check results and that no main Cloudflare workflow is running. Capture both serving Worker versions and traffic, active database epoch and revision, cron and consumer state, current source scope and allowance, daily enablement, and the $18 and $20 gates. Verify a fresh encrypted recovery archive.
2. The PM's approved database operator applies the two files in order with `scripts/prepare-reviewed-release-migration.mjs` and their exact hashes. Verify the journal version, name, statement count and retained SQL digest for each. If acknowledgement is lost, read the same journal row before retrying.
3. The PM merges. Tie readback to the exact main deployment, successful checked checkpoint and both serving Worker versions. Confirm public health, active epoch, cron/consumer state, the pre-pause source settings and budgets, and the daily briefing flag. Preserve the baseline absence of recurring three-channel activation. An expired pilot is not renewed.
4. Verify the signed-in source picker at studio, person and channel levels and preview an unsaved link. The hosted cohort procedure is separately fenced by the PM. If authorized, verify two keyword bulk approvals, a refused bulk recap approval, one individual recap approval and one rejection. Reconcile all fixture rows, exact audit descendants and aggregate before/after counts.
5. On rollback, use the saved checked checkpoint and exact predecessor Worker versions. Leave installed SQL and journal history in place. If hourly claim behavior needs reverting, use a reviewed forward migration restoring the prior function definition. Never remove legitimate review, archive, lease, or charge history.

## Disposable hosted smoke

[Reviewed SQL](flow5-pm-test-2026-12-02.sql) is limited to four marked drafts on a new synthetic source ID owned by the authorized reader. Deleting an archive row can invalidate its source lease, so the SQL checks the synthetic source ID against current workspace, collection state and provider jobs. The archive's publication and collection timestamps remain historical. The smoke uses exact review IDs, the target-specific detail route and the two existing decision endpoints. A date-filtered list can contain real drafts and must never supply decision IDs for this smoke. The SQL rehearsal on the local archive reached two bulk keyword approvals, a refused bulk recap, explicit recap approval and rejection, removed the fixture and its audit descendants, and returned byte-identical aggregate before/after counts.

Use an owner-only Clerk sign-in ticket with at most five minutes of validity. End the smoke session and revoke any remaining test access. Save private inputs and receipts outside Git. No live ticket, fixture, decision, release or supplier action was used in preparation.

## Verification

The local catalogue check, typecheck, application build and PostgreSQL-enabled Vitest run passed. Vitest reported 4,706 passed, with one optional private replay skipped. The branch adds a two-width Playwright check to the Cloudflare workflow in a pinned Playwright Ubuntu image. The hosted check must pass on the final head.

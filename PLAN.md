# Plan

**Goal (founder, 4 December):** import new videos, analyse the transcripts, and publish cited bullet points and keywords on the website and in the daily recap, fast and without the founder approving things. Only items below 50% confidence go to the founder.

**How (founder, 5 December):**
- Independent services ([decision](docs/DECISIONS.md), [design](docs/pipeline/DESIGN.md)).
- Claude threads build them, under the speed rules in [AGENTS.md](AGENTS.md).
- Before starting an item, put your thread's name on it.

## Now

- Nothing in progress.

## Next

- [ ] **1 January: set the Pipeline v2 budgets to the $5 split** (whoever runs first that day). December's caps are higher only because of the 8 December backfill. One statement:
  `update pipeline_services set monthly_budget_usd = case name when 'checker' then 1.90 when 'discovery' then 1.30 when 'takeaways' then 0.60 when 'transcripts' then 0.60 when 'keywords' then 0.30 when 'guides' then 0.30 else 0 end;`
  Expected spend is about $3.70 a month at today's volume.
- [ ] Guides: paused on 9 December. Before switching them back on, fix the 9 runs that failed with "Invalid guide citation or step order" (founder's guide thread).
- [ ] Checker: flag prices whose decimal looks mis-transcribed (not in `ck5` either).
- [ ] Grow the labelled test set ([PHASE-2-TEST-SET.json](docs/pipeline/PHASE-2-TEST-SET.json): 10 videos, labelled by an agent) with about an hour of founder labelling.
- [ ] Email reminders: the Recap service sends the optional reminder at the reader's time. They are off for now.
- [ ] Remove the old pipeline's remaining code: the workers in `netlify/functions`, their SQL functions and tests, and `scripts/flow9-readiness.mjs`.
- [ ] Move Clerk to its production instance.
- [ ] Account deletion: the Delete account button stays disabled because `ACCOUNT_LIFECYCLE_ENABLED` was never set (see docs/tech/ACCOUNT-LIFECYCLE-2026-11-07.md). Deleting recap history and exporting both work.

## Then

- [ ] Channels become data: switch on catalogue channels by adding rows to `pipeline_channels`, within the budget.
- [ ] Free database space by removing the old pipeline's review records. This deletes production data, so the founder decides ([checklist](docs/v0/MORNING.md)).

## Done

- **11 December, one failed transcript no longer makes a recap partial.** After 3 failed attempts an item is "skipped: no transcript": recaps leave it out of coverage and say so in one line, health reports `skipped` separately, and the admin review screen lists it with the reason. One retry a day later still runs, then nothing more. Instagram timestamps written as minutes.seconds are read correctly, and one bad evidence row no longer discards a whole post.
- **10 December, the owner's queue drains itself (therecap post-MVP fix).** Items below 50% that nobody decides within 24 hours, or past 5 waiting, are rejected automatically and never published (migration 0008). Counts show in the admin review screen and in `/api/health?pipeline=v2`.
- **9 December, Pipeline v2 at about $3.70 a month and the owner queue (therecap MVP lane).**
  - Checker `ck5` (#132): items at 50% or more publish, as the owner decided on 4 December. The owner queue went from 24 to 5, and keyword checks now see the passage that names the keyword.
  - Takeaways `tk3` (#133): Haiku 5.5 writes up to 7 drafts, keeps hedges and applies the checker's rules while drafting. It is live for new videos, and older videos keep `tk2` through `fallbackVersions` (migration 0007).
  - Budgets moved to the checker before it stopped, with guides paused. The total went from $9.15 to $7.66.
  - Health flags takeaways or keywords only when items were never checked, not when every item failed the check.
- **8 December, step-by-step guides (founder’s guide thread).** The guide check saves and displays the full sequence separately on the source card when the imported evidence supports it.

- **8 December, Instagram media analysis (founder’s Instagram thread).** Verified reels, carousels and photos and replayed all 25 archive posts and one failed reel ([results](docs/evidence/2026-12-08-instagram-replay.md)). Oversized reels are processed in full (#128).
- **8 December, public Instagram and LinkedIn posts.** Discovery checks followed profiles daily within its budget. Cards and recaps use checked findings with quotes and original post links (#122, #123).
- **8 December, readers on Pipeline v2.**
  - Cards and the Daily recap service read the new published items, and the switch is on (#110).
  - Discovery follows readers' YouTube channels (#111), including pasted @handle links (#114).
  - Empty cards say why (#112).
- **8 December, old pipeline retired.**
  - Its switches are off.
  - The jobs worker and its queues are deleted, and the website is one plain worker (#113).
  - Refresh buttons and `/api/collect` are gone, and all AI goes through OpenRouter (#115).
  - Database compacted from 376 MB to 323 MB.
- **8 December, checker `ck4` and health.** On the 23 newest videos, takeaways passing rose from 43% to 67% and no video is left without takeaways; `ck4` also catches beliefs stated as facts (#119). `/api/health?pipeline=v2` reports Pipeline v2 health (#120).
- **8 December, MVP done.** Signed-in review at 1440 and 390: 37 cards, recap with timestamped quotes, no sideways scrolling. Settings copy fixed (#117).
- **5 December, phases 0 to 2.**
  - The founder approved decisions 1 to 5, and all six services went live.
  - The owner review screen was added (#104).
  - The new pipeline beat the old one on accuracy, coverage, cost and time ([comparison](docs/pipeline/COMPARISON.md)).
- **5 December, speed rules.** Claude builds therecap and CI checks the rules ([decision](docs/DECISIONS.md)).

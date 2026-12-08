# Plan

**Goal (founder, 4 December):** import new videos, analyse the transcripts, and publish cited bullet points and keywords on the website and in the daily recap, fast and without the founder approving things. Only items below 50% confidence go to the founder.

**How (founder, 5 December):**
- Independent services ([decision](docs/DECISIONS.md), [design](docs/pipeline/DESIGN.md)).
- Claude threads build them, under the speed rules in [AGENTS.md](AGENTS.md).
- Before starting an item, put your thread's name on it.

## Now

- [ ] **PM lane (Claude):** checker `ck4`. On the 23 newest videos only 43% of takeaways passed and 6 videos had none. Most failures were the rules being too strict (synonyms, units, model numbers) or the takeaway naming its subject from elsewhere in the video. `ck4` runs beside `ck3`; readers switch when it measures better.
- [ ] **PM lane (Claude):** Pipeline v2 health in `/api/health`.

## Next (after MVP)

- [ ] Checker: flag prices whose decimal looks mis-transcribed (left out of `ck4`).
- [ ] Grow the labelled test set ([PHASE-2-TEST-SET.json](docs/pipeline/PHASE-2-TEST-SET.json): 10 videos, labelled by an agent) with about an hour of founder labelling.
- [ ] Email reminders: the Recap service sends the optional reminder at the reader's time. They are off for now.
- [ ] Remove the old pipeline's remaining code: the workers in `netlify/functions`, their SQL functions and tests, and `scripts/flow9-readiness.mjs`.
- [ ] Move Clerk to its production instance.
- [ ] Account deletion: the Delete account button stays disabled because `ACCOUNT_LIFECYCLE_ENABLED` was never set (see docs/tech/ACCOUNT-LIFECYCLE-2026-11-07.md). Deleting recap history and exporting both work.

## Then

- [ ] Channels become data: switch on catalogue channels by adding rows to `pipeline_channels`, within the budget.
- [ ] Free database space by removing the old pipeline's review records. This deletes production data, so the founder decides ([checklist](docs/v0/MORNING.md)).

## Done

- **8 December, readers on Pipeline v2.**
  - Cards and the Daily recap service read the new published items, and the switch is on (#110).
  - Discovery follows readers' YouTube channels (#111), including pasted @handle links (#114).
  - Empty cards say why (#112).
- **8 December, old pipeline retired.**
  - Its switches are off.
  - The jobs worker and its queues are deleted, and the website is one plain worker (#113).
  - Refresh buttons and `/api/collect` are gone, and all AI goes through OpenRouter (#115).
  - Database compacted from 376 MB to 323 MB.
- **8 December, MVP done.** Signed-in review at 1440 and 390: 37 cards, recap with timestamped quotes, no sideways scrolling. Settings copy fixed (#117).
- **8 December, spending.** The new pipeline's budgets total $5.90 a month. The AI services use OpenRouter key `therecap-prod`, capped at $5 a month.
- **5 December, phases 0 to 2.**
  - The founder approved decisions 1 to 5, and all six services went live.
  - The owner review screen was added (#104).
  - The new pipeline beat the old one on accuracy, coverage, cost and time ([comparison](docs/pipeline/COMPARISON.md)).
- **5 December, speed rules.** Claude builds therecap and CI checks the rules ([decision](docs/DECISIONS.md)).

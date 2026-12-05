# Plan

Rebuild collection and analysis as independent services next to the current pipeline, compare both on the same videos, then switch. Decided by the founder on 5 December 2026 ([decision](docs/DECISIONS.md), [design](docs/pipeline/DESIGN.md), [review](docs/tech/PIPELINE-REVIEW-2026-12-05.md)). Sizes are rough estimates, not commitments.

## Phase 0 · Unblock — done 5 December

- [x] Decisions recorded; lighter working rules in AGENTS.md; running logs archived in docs/archive.
- [x] Provider limits checked: Apify account $5 a month; new OpenRouter key $50 total (founder to change to $2 monthly, see docs/v0/MORNING.md).

## Phase 1 · Videos and transcripts — live 5 December

- [x] Pipeline tables (`pipeline_*`), journal, rehearsal and apply scripts.
- [x] Discovery service: YouTube public feed every 15 minutes for the three pilot channels.
- [x] Transcripts service: one Apify run per batch, run-finished webhook, five-minute sweep, numbered segments.
- [ ] Compare a week of discovery and transcripts against the current pipeline's archive: videos found, delay from upload, caption coverage, cost.

## Phase 2 · Takeaways, keywords, checking — about one to two weeks

- [x] Takeaways, Keywords and Checker built, deployed and run on the 10 backfilled pilot videos (5 December).
- [x] First iteration: `tk2` (evidence phrase, one fact per takeaway) beat `tk1` on the same videos (65% vs 36% passing); `tk2` and checker `ck3` are active.
- [ ] Number rule: treat "about/around/approximately/roughly" and "%/percent" as the same qualifier (next checker version).
- [x] Build the [agent-labelled test set](docs/pipeline/PHASE-2-TEST-SET.json) and compare the [retained outputs](docs/pipeline/PHASE-2-COMPARISON.md) on accuracy, coverage, cost and time.
- [ ] Check an unseen, ordinary scheduled cohort for attribution, qualifications and full-transcript conflicts before a reader switch. Keep `tk2` / `kw1` / `ck3` as the recommended shadow defaults.

## Phase 3 · Switch and clean up — about a week

- [ ] Reader cards and the daily recap read `pipeline_published_takeaways` and `pipeline_published_keywords`; a Daily recap service replaces the old briefing worker.
- [ ] Owner review screen for borderline items in the new tables.
- [ ] Turn off the old collection and analysis workers; remove the old analysis versions, the release pause machinery and per-reader analysis; reclaim database space (373 MB of the plan's 500 MB today).
- [ ] Channels become data: switch on catalogue channels by adding rows to `pipeline_channels`, budget permitting.

## Next action

Verify the next ordinary cohort against the comparison rubric and prepare the reader and owner review connections for phase 3.

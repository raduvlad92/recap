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
- [ ] Read the first results with the founder.
- [ ] Build the labelled test set from saved pilot videos and the existing human labels (about an hour of founder labelling).
- [ ] Compare old and new on accuracy, coverage, cost and time. Switch `activeVersion` only if the new version wins.

## Phase 3 · Switch and clean up — about a week

- [ ] Reader cards and the daily recap read `pipeline_published_takeaways` and `pipeline_published_keywords`; a Daily recap service replaces the old briefing worker.
- [ ] Release the Pipeline v2 owner review screen after applying `0002_pipeline_owner_review` and verifying the private admin route. It shows undecided borderline items for the active versions.
- [ ] Turn off the old collection and analysis workers; remove the old analysis versions, the release pause machinery and per-reader analysis; reclaim database space (373 MB of the plan's 500 MB today).
- [ ] Channels become data: switch on catalogue channels by adding rows to `pipeline_channels`, budget permitting.

## Next action

Compare the new pipeline's takeaways and keywords with the current pipeline's output for the same pilot videos, start the labelled test set, and connect an owner review screen for borderline items.

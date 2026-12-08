# Plan

**Goal (founder, 4 December):** import new videos, analyse the transcripts, and publish cited bullet points and keywords on the website and in the daily recap, fast and without the founder approving things. Only items below 50% confidence go to the founder.

**How (founder, 5 December):**
- Independent services run beside the current pipeline. We compare both on the same videos, then switch ([decision](docs/DECISIONS.md), [design](docs/pipeline/DESIGN.md)).
- Claude threads build it, under the speed rules in [AGENTS.md](AGENTS.md).
- Before starting an item, put your thread's name on it. Sizes are rough estimates.

## Now

- [ ] **Website cards and the daily recap read the new published items.**
  - Reader cards read `pipeline_published_*` directly.
  - A new Daily recap service writes recap snapshots.
  - It switches on when ready, because the new pipeline won the comparison.
  - Codex's #105 was closed because it rewrote the old recap function.
  - Owner: PM MVP lane (took over 8 Dec, Speed Up thread idle).

## Next

- [ ] Checker `ck4`:
  - treat "about", "around", "approximately" and "roughly" as the same qualifier, and "%" the same as "percent";
  - flag predictions stated as facts;
  - flag prices whose decimal looks mis-transcribed.
- [ ] Grow the labelled test set ([PHASE-2-TEST-SET.json](docs/pipeline/PHASE-2-TEST-SET.json), 10 videos labelled by an agent) with about an hour of founder labelling.

## Then

- [ ] Switch the website and the daily recap to the new items. Turn off the old collection and analysis workers, and reclaim database space (373 MB of the plan's 500 MB).
- [ ] Channels become data: switch on catalogue channels by adding rows to `pipeline_channels`, within the budget.

## Done

- **5 December, phases 0 and 1.** The founder approved decisions 1 to 5. The pipeline tables, Discovery (feeds every 15 minutes) and Transcripts (one Apify run per batch) are live.
- **5 December, first analysis.** Takeaways, Keywords and Checker are live:
  - `tk2` and `ck3` are active;
  - on the 10 pilot videos, 65% of takeaways and 81% of keywords pass;
  - cost is about $0.035 per video.
- **5 December, owner review screen.** Administration → Pipeline v2 review lists borderline items for the active versions, with the cited transcript lines. Approve or Reject decides each one (#104).
- **5 December, same-video comparison.** The new pipeline beat the old one on accuracy, coverage, cost and time, so under decision 1 the website switches once its reader code is ready ([comparison](docs/pipeline/COMPARISON.md)).
- **5 December, speed rules.**
  - Claude builds therecap; the ProjectManager's Codex lanes are retired.
  - CI checks the rules.
  - The founder's decision is in [DECISIONS](docs/DECISIONS.md).

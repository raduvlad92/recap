# Current status · 5 December 2026

One page, edited in place. The running log up to 4 December is in [docs/archive](docs/archive/STATUS-2026-10-15-to-2026-12-04.md).

## Direction

On 5 December the founder approved rebuilding collection and analysis as independent services beside the current pipeline, comparing both on the same videos, then switching ([decision](docs/DECISIONS.md), [review](docs/tech/PIPELINE-REVIEW-2026-12-05.md), [design](docs/pipeline/DESIGN.md), [plan](PLAN.md)).

## How work runs (5 December)

- Claude threads build therecap, under the speed rules in [AGENTS.md](AGENTS.md). The founder asked for this so OpenAI's agents can't make the project slow again.
- The ProjectManager's Codex lanes TA, TB and TC are retired. Its four scheduled 72-hour Flow 9 checks are paused.
- CI enforces the rules: `.github/scripts/speed-rules.mjs` checks every pull request, and `pipeline/test/speed-contract.test.ts` keeps the services fast and independent.

## Website and current pipeline

- recap.filternode.dev runs on Cloudflare from main; sign-in uses the Clerk development instance.
- The current pipeline keeps running unchanged for TechLinked, ShortCircuit and Gamers Nexus: daily discovery from 19:00 UTC, automatic checked takeaways and keywords, owner queue for uncertain items, daily recap at 08:00 Berlin. Its $20 monthly cap with an $18 operating stop still applies. No new features go into it.
- Catalogue: 600 researched channels across 560 creator records; public creator pages; collection runs only for the pilot channels.

## Pipeline v2 (live beside the current pipeline)

- Five services run as separate Cloudflare Workers, each with its own queue, schedule, switch and monthly budget (transcripts $0.30, takeaways $1.20, keywords $0.10, checker $0.40; total $2). [Operating guide](pipeline/README.md)
- **First live run, 5 December:** Discovery read the three pilot feeds and recorded 11 videos from the past week (one Short, skipped). Transcripts sent the other 10 to one Apify run: started 05:05:55 UTC, finished 05:07:06 through Apify's callback, 10 of 10 captioned, **$0.04**. Takeaways (five per video) and keywords (15 per video) followed within seconds, then the independent check.
- **Version 1 results (10 videos):** 18 of 50 takeaways passed and 98 of 150 keywords passed (4 borderline for the owner). About 23 of the 32 failed takeaways were stopped by the rules, mostly because the model cited a segment next to the right one, plus a few false alarms from the name rule. Total spend for the batch **$0.47, about $0.05 per video**.
- **Version 2, active since 05:45 UTC:** one fact per takeaway plus a short exact phrase that code uses to place the citation (`tk2`); checker `ck3` takes names from nearby segments, the title or the channel and keeps numbers strict, and checks keywords with a cheaper model. On the same 10 videos: **28 of 43 takeaways pass (65%, up from 36%)**, citations are tighter (2.2 segments instead of 3.0), every video has published takeaways, and **122 of 150 keywords pass (81%)**. Six borderline items wait for the owner. The remaining failures are mostly real catches (dropped qualifications, one-source claims stated as fact, scope widened); a few come from the number rule treating "about" and "around" as different.
- **Cost:** $0.88 in total today including both versions and re-checks; steady state is about **$0.035 per video** (transcript $0.004, takeaways $0.022, keywords $0.0015, checks $0.008). From discovery to checked takeaways took about five minutes.
- **Owner review screen:** Administration → Pipeline v2 review lists the borderline items for the active versions, with the cited transcript lines. Approve publishes an item; Reject withholds it (#104).
- **Not yet visible to readers.** The new results sit in `pipeline_published_takeaways` and `pipeline_published_keywords`. Reader cards and the daily recap will connect through #105, behind a switch.
- **Live check, 09:29 UTC:**
  - all three feeds were checked at 09:15 and were healthy;
  - there have been no new uploads since this morning's 11;
  - 28 takeaways and 122 keywords are published;
  - spending so far is $0.88.
- Two bugs found by the first live run and fixed with tests: Workers reject `fetch` called with another `this`; YouTube's feed header omits the channel ID's "UC" prefix.

## Known limits

- Database: 373 MB of the free plan's 500 MB; the old per-reader archive is the main user of space.
- The OpenRouter key for the new services has a one-time $50 limit; the founder is asked to change it to $2 a month ([checklist](docs/v0/MORNING.md)).
- At about $0.035 per video, the $2 monthly budget covers roughly 30 more videos this month after today's tests; later December videos would wait for January unless the owner raises it ([checklist](docs/v0/MORNING.md)).
- The labelled test set and the comparison against the current pipeline's output for the same videos are the next work (phase 2).

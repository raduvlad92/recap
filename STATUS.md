# Current status · 9 December 2026

One page, edited in place. The running log up to 4 December is in [docs/archive](docs/archive/STATUS-2026-10-15-to-2026-12-04.md).

## Direction

On 5 December the founder approved rebuilding collection and analysis as independent services ([decision](docs/DECISIONS.md), [design](docs/pipeline/DESIGN.md), [plan](PLAN.md)). The new pipeline won the same-video comparison, and since 8 December readers see only its results.

## How work runs

- Claude threads build therecap under the speed rules in [AGENTS.md](AGENTS.md); CI checks them on every pull request.
- 8 December: the ProjectManager's MVP lane leads the push to MVP.

## What readers get (Pipeline v2, since 8 December)

- recap.filternode.dev runs on Cloudflare as one worker (`therecap-web`), deployed on every push to main. Sign-in uses the Clerk development instance.
- **Cards:** for each followed YouTube channel, the videos with only the takeaways and keywords that passed the independent check. Each takeaway has its transcript quote and a timestamped link, and the full transcript opens on request. Empty cards say why: "Short · not summarized" or "No takeaway passed the check".
- **Daily recap:** one recap per reader per local day at the reader's chosen time. It has up to five topics ranked by the reader's interests and lists all updates. History, export and delete work as before. It makes no model call.
- **Channels:** Discovery follows every YouTube channel a reader follows, including pasted @handle links (21 channels now). Discovery also checks up to eight followed Instagram accounts and eight LinkedIn profiles or company pages per day, with checked findings from public post text in cards and recaps.
- Live now: 34 analysed videos, every one with published takeaways (95 in all) and keywords (381). The first v2 recap was written on 8 December.

## Old pipeline: switched off

- All of its collection, analysis, recap and social switches are off.
- On 8 December the old jobs worker and its two queues were deleted.
- The website's refresh buttons and `/api/collect` are removed.
- Every AI call goes through OpenRouter; the direct OpenAI route is gone.
- Its stored data stays: old archive cards and recap history.
- Email reminders were already off and stay off. No worker sends them now.

## Pipeline v2 services

- Six Cloudflare Workers: Discovery, Transcripts, Takeaways, Keywords, Checker and Recap. Each has its own switch and monthly budget ([operating guide](pipeline/README.md)).
- **Active versions (9 December):**
  - Takeaways `tk3`, written by claude-haiku-5.5, for new videos. Older videos keep `tk2` (Sonnet) unless fewer than 2 of their takeaways passed; those 27 are being re-written with `tk3`.
  - Checker `ck5`. Its confidence is how likely an item is accurate, so items at 50% or more publish and only items below go to the owner.
  - On the 20 newest videos, `tk3` publishes 4.25 takeaways per video at an 87% pass rate, and every video has at least 2. `tk2` managed 2.7 per video at 66%, with 14 of 20 videos at 2 or more.
  - Switching to `ck5` raised published keywords from 593 to 663 and cut the owner's queue from 24 to 5.
  - Borderline items go to Administration → Pipeline v2 review.
- **Step-by-step guides are paused** (9 December) to fund the checker; 9 guide runs had failed with "Invalid guide citation or step order".
- **Health:** `/api/health?pipeline=v2` reports `ok` or `failing` with the names of failing checks (discovery, transcripts, takeaways, keywords, budget, recap). Plain `/api/health` reads no database.
- **Same-video comparison** against the old pipeline ([details](docs/pipeline/COMPARISON.md)):
  - takeaways: 2.56 per video, 74% supported (old: 1.56, 64%);
  - cost: $0.036 per video (old: $0.144);
  - time: under 30 minutes (old: about 65 hours).
- **Budgets for December:**
  - checker $3.00, takeaways $2.10, discovery $1.20, transcripts $0.80, keywords $0.30, guides $0.26 (paused), so $7.66 in total.
  - That is down from $9.15. It covers what the 8 December backfill already spent.
  - From 1 January the split is $5.00 (see PLAN).
- **Actual spend:**
  - December so far is $3.50, from `pipeline_spend`. Most of it came from the 8 December one-offs: the 7-day backfill of new channels, the Instagram replay and the `ck4` re-check.
  - The steady run rate is now about $0.12 a day, or about $3.70 a month. That assumes about 4.5 analysed YouTube videos, 1 Instagram post and 0.5 LinkedIn posts a day.
  - December should end near $6.50 for Pipeline v2.
  - Measuring `ck5` and `tk3` cost about $1.65 more, on a separate capped key (`therecap-eval-mvp`, $3 a month).
- **Provider caps:** the AI services use the OpenRouter key `therecap-prod`, capped at $5 a month. The Apify account is capped at $5 a month.

## Known limits

- Database: 323 MB of the free plan's 500 MB. Compaction on 8 December freed 53 MB without deleting anything. Most of the rest is the old pipeline's review records. Removing them would need the founder, because it deletes production data.
- Some Instagram posts from the 8 December replay have nothing published because every item failed the check. Health shows `failing` for takeaways or keywords while any post from the last day is like that.
- The labelled test set has 10 videos, labelled by an agent.
- `scripts/flow9-readiness.mjs` still expects the retired jobs worker. It is unused.

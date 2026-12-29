# Current status · 29 December 2026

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
- Live now (9 December): 73 analysed videos and posts (40 YouTube, 30 Instagram, 3 LinkedIn), with 240 published takeaways and 663 keywords. Every one has published takeaways, and every YouTube video has at least 2. The first v2 recap was written on 8 December.

## Old pipeline: switched off

- All its collection, analysis, recap and social switches are off. On 8 December the old jobs worker and its two queues were deleted, and the website's refresh buttons and `/api/collect` were removed.
- Every AI call goes through OpenRouter. Old archive cards and recap history stay. Email reminders stay off; no worker sends them.

## Pipeline v2 services

- Six Cloudflare Workers: Discovery, Transcripts, Takeaways, Keywords, Checker and Recap. Each has its own switch and monthly budget ([operating guide](pipeline/README.md)).
- **Active versions (9 December):**
  - Takeaways `tk3`, written by claude-haiku-5.5, for new videos. Older videos keep `tk2` (Sonnet) unless fewer than 2 of their takeaways passed; those 27 were re-written with `tk3` for $0.05 (YouTube 84% pass, Instagram 94%). On the 20 newest videos `tk3` publishes 4.25 takeaways per video at 87%, every video with at least 2 (`tk2`: 2.7 at 66%, 14 of 20).
  - Checker `ck5`: its confidence is how likely an item is accurate, so items at 50% or more publish and only those below go to the owner (Administration → Pipeline v2 review). It raised published keywords from 593 to 663 and cut the owner's queue from 24 to 5.
  - **The owner's queue drains itself (10 December).** An item below 50% that nobody decides within 24 hours is rejected automatically, never published, and kept with the reason "expired, low confidence". At most 5 wait; a sixth rejects the oldest. The checker does this on its schedule with no model calls. The admin review screen and `/api/health?pipeline=v2` (`review`: waiting, expired) show the counts, and health fails `review` if the queue ever piles up.
- **Discovery fallback (12 December).** YouTube's public feeds returned 503 for most channels from about 02:15Z, while channel pages loaded. When a feed fails, Discovery now reads the channel's public videos page instead (free, no key; uploads from the last 48 hours, accurate to the hour; members-only videos skipped, as they have no public transcript). Each channel keeps its last day of checks, and `/api/health?pipeline=v2` shows `discovery` (feed, fallback, failing, and when the outage started); health fails `discovery` when a channel can't be read for an hour.
- **Skipped: no transcript (11 December).** After 3 failed attempts (or once retries stop), an item is skipped: the recap leaves it out of its coverage instead of saying "partial", `/api/health?pipeline=v2` reports `skipped` as its own count, and Administration → Pipeline v2 review lists it with the reason. One retry a day later still runs; if it fails, no further attempts or spend.
- **Step-by-step guides are paused** (9 December) to fund the checker; 9 guide runs had failed with "Invalid guide citation or step order".
- **Health (19 December):** plain `/api/health` has a `pipeline` section: `status` ok or degraded, and `failing` naming any of `discovery_stale` (no run in 2 hours), `instagram_stale` (last 2 Instagram runs found no post, or none for 72 hours), `transcripts_late`, `takeaways_late` (6 hours; Shorts, no-captions, members-only, skipped and ad items are by design), `over_budget` or `unreadable`. Three small reads, cached 5 minutes, always HTTP 200. `?pipeline=v2` adds the fuller checks. On 29 December `instagram_stale` is on because the 8 followed accounts posted nothing after 23 December; not a fault.
- **Same-video comparison** against the old pipeline ([details](docs/pipeline/COMPARISON.md)): 2.56 takeaways per video at 74% supported (old 1.56, 64%), $0.036 per video (old $0.144), under 30 minutes (old about 65 hours).
- **December budgets:** checker $3.00, takeaways $2.10, discovery $1.20, transcripts $0.80, keywords $0.40 (raised from $0.30 on 13 December so keywords do not pause before month end), guides $0.26 (paused): $7.76, covering the 8 December backfill. From 1 January the split is $5.00 (see PLAN).
- **Actual spend:** December so far is $3.50 (`pipeline_spend`), mostly the 8 December one-offs (7-day backfill, Instagram replay, `ck4` re-check). The steady run rate is about $0.12 a day, about $3.70 a month (estimate: 4.5 YouTube videos, 1 Instagram post and 0.5 LinkedIn posts a day). December should end near $6.50. Measuring `ck5` and `tk3` cost about $1.65 more on a separate key (`therecap-eval-mvp`), disabled on 9 December when measurement ended. Both keys count toward the $5 project total ($4.11 so far this month).
- **Provider caps:** OpenRouter key `therecap-prod` and the Apify account are each capped at $5 a month.

## Known limits

- Database: 323 MB of the free plan's 500 MB. Compaction on 8 December freed 53 MB without deleting anything. Most of the rest is the old pipeline's review records; removing them needs the founder.
- Some Instagram posts from the 8 December replay have nothing published because every item failed the check.
- The labelled test set has 10 videos, labelled by an agent. `scripts/flow9-readiness.mjs` still expects the retired jobs worker; it is unused.

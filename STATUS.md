# Current status · 8 December 2026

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
- Active versions: takeaways `tk2` and checker `ck4` (since 8 December). On the 23 newest videos, 67% of takeaways pass (43% under `ck3`) and no video is left without takeaways; 5 videos have only one, because only two were drafted. On all 34 videos 68% of takeaways and 76% of keywords pass. Borderline items go to Administration → Pipeline v2 review.
- **Health:** `/api/health?pipeline=v2` reports `ok` or `failing` with the names of failing checks (discovery, transcripts, takeaways, keywords, budget, recap). Plain `/api/health` reads no database.
- **Same-video comparison** against the old pipeline ([details](docs/pipeline/COMPARISON.md)):
  - takeaways: 2.56 per video, 74% supported (old: 1.56, 64%);
  - cost: $0.036 per video (old: $0.144);
  - time: under 30 minutes (old: about 65 hours).
- **Budgets per month:** transcripts $1.00, takeaways $3.40, keywords $0.30, checker $1.20, and social Discovery $2.50, so $8.40 in total. YouTube Discovery and Recap spend nothing.
- **Actual spend:** December so far is $2.27, from `pipeline_spend` (checker $0.95 of its $1.20, including the one-off `ck4` re-check at $0.35). At about 4 new videos a day the run rate is about $0.16 a day, so the checker reaches its budget around 17 December.
- **Provider caps:** the AI services use the OpenRouter key `therecap-prod`, capped at $5 a month. The Apify account is capped at $5 a month.

## Known limits

- Database: 323 MB of the free plan's 500 MB. Compaction on 8 December freed 53 MB without deleting anything. Most of the rest is the old pipeline's review records. Removing them would need the founder, because it deletes production data.
- Videos sometimes get only two or three drafted takeaways (9 of the 23 newest), which caps what can publish.
- The labelled test set has 10 videos, labelled by an agent.
- `scripts/flow9-readiness.mjs` still expects the retired jobs worker. It is unused.

# Pipeline review · 5 December 2026

The founder asked why collecting videos, writing takeaways and keywords, and keeping them accurate had become so slow, and asked for a faster design made of independent services. This is the review of `main` at `96068ec` (PR #101). It was read-only: no production system, database or provider was contacted. The founder approved all five recommendations the same day ([decision](../DECISIONS.md)). A visual version was shared privately as an artifact.

## Findings

**1. Everything hung off one switch.** All nine background jobs ran in one Cloudflare program, from one queue, released together; the Collection, Enrichment, Generation and Verification "services" were sections of that program (`cloudflare/jobs.ts:1–18`). Every job and every signed-in request first read one shared control record whose error still said "Processing is paused during the hosting migration" (`cloudflare/runtime.ts:52–55`). Analysis ran only while the collection pilot matched the exact release. Each video was stored and analysed per reader (`reader_source_update_archive.sql:12`). The code accepted exactly three pilot channels (`hourly-collection.ts:108`).

**2. Money limits in cents stopped work for days.** Every AI call reserved a flat $0.10 regardless of its cost (`keyword-learning.ts:112`) against a $1.00 daily pilot cap; the 3 December catch-up used $0.91 and new analysis waited for the next UTC day (`PLAN.md:13` at the time). Unclear charges stayed held until cleared by hand. Limits stacked per call, task, day, reader, pilot and month.

**3. The AI step drafted a lot and kept little.** About 9 calls for a short video and 17 or more for a long one, one after another, one video at a time (`automatic-content.ts:767`; `automatic-video-keywords.ts:58`). Long videos got at most two takeaways, written only from the middle 12,000 characters (`automatic-content.ts:541`). Since 1 December 70.5% of checked items were discarded (`DEMO-LOG.md:9` at the time); the 26 November audit found 15 of 50 drafts acceptable and 0 of 15 takeaway drafts (`flow5-draft-quality-2026-11-26.md:10–11`).

**4. Shipping any change was slow.** A release paused all processing and needed zero running work; test and script changes triggered it (`.github/workflows/cloudflare-duplicate.yml:22–39`; `scripts/cloudflare-release-state.mjs:95`). Releases stalled or failed on 4, 7, 11–12 and 25 November and 1 December; nothing new was archived from 13 to 25 November. About 8,300 lines of live business rules sat in PL/pgSQL, 13 migrations edited stored functions by find-and-replace, and four old analysis versions still shipped. Documentation and evidence files changed 1,518 times on main against 652 for application code; commits fell from 73 a week in late October to about 20.

**5. New videos were looked for once a day.** Discovery ran from 19:00 UTC, at most three videos per channel, and waited 25 seconds for Apify runs that took 75 to 107 seconds, so imports landed an hour later (`hourly-collection.ts:63, 486, 535`; `YOUTUBE-PILOT-COLLECTION-2026-12-02.md:22`). Typical delay: the next evening run plus an hour; worst case about 25 hours.

## Recommendation (approved)

Six small services joined by queues, each with its own switch, schedule, tables and deployment, processing each video once for all readers; built beside the current pipeline and switched over only after a side-by-side comparison. Accuracy comes from citing numbered transcript segments (code inserts the exact quote), deterministic number, currency and name rules before any AI, one independent check per video, and a labelled test set that decides model or prompt changes. See [the design](../pipeline/DESIGN.md).

| | Before (measured) | After (estimate until phase 2 measures it) |
|---|---|---|
| Upload to stored transcript | next 19:00 UTC run plus about an hour; up to about 25 hours | about 15 to 35 minutes |
| AI calls per video | about 9 to 17, one after another | 3 for most videos, in parallel |
| Takeaways for a long video | at most 2, middle part only | up to 5, whole video |
| AI cost per video | $0.10 to $0.42 settled (newer plan $0.10 to $0.12) | about $0.04 to $0.10 |
| Shipping one change | about 25 minutes with all processing paused | one service in minutes, others keep running |
| Adding a channel | migration, code change and release | add a row |

The five decisions: build beside and switch after comparison; check the YouTube public feed every 15 to 30 minutes; let the providers enforce the spending limits; lighter working rules; analyse each video once for all readers.

# Pipeline v2 design

Approved by the founder on 5 December 2026 ([decision](../DECISIONS.md), [review](../tech/PIPELINE-REVIEW-2026-12-05.md)). This replaces the current collection and analysis pipeline with small services that run in parallel and can be switched off, replaced or deployed one at a time. It is built beside the current pipeline and takes over only after a side-by-side comparison.

## Principles

1. **One job per service.** Each service reads one kind of input, writes the tables it owns and passes a video ID on. No service writes another service's table.
2. **The database is the source of truth; queues are only a fast nudge.** Every service also runs a periodic sweep that finds its pending work in the database. A lost queue message, a disabled service or a failed deploy delays work; it never loses it.
3. **Idempotent by key.** Work is keyed by video ID (and version for analysis). Doing the same work twice gives the same rows. There is no global epoch, pause or release fence.
4. **One copy per video for all readers.** Videos, transcripts and analysis results are global. Reader follows stay in the reader's own records and are never copied here.
5. **Its own switch and budget.** Each service has a row in `pipeline_services`: `enabled`, `monthly_budget_usd` and `settings` (model, version, limits). Flipping one row affects only that service.
6. **Providers enforce the hard limits.** Each paid service records actual spend in `pipeline_spend` and stops when its monthly budget is reached. The OpenRouter key and Apify account carry hard monthly limits as the backstop. No per-call holds or reservations.
7. **Cite, don't copy.** Transcripts are stored as numbered segments. Models answer with segment numbers; code inserts the exact quote.
8. **Versions side by side.** Analysis rows carry a `version`. A new prompt or model runs as a new version on the same videos; `settings.activeVersion` decides what readers see. With `settings.fallbackVersions` (for example `["tk2"]`), a video that has no finished run of the active version shows the first fallback it has, so a new version can go live for new videos without paying to redo older ones.

## Services

| Service | Trigger | Reads | Writes (owns) | Sends to |
|---|---|---|---|---|
| `discovery` | cron every 15 min | `pipeline_channels` | `pipeline_videos`, channel check fields | `pipeline-transcripts` queue |
| `transcripts` | queue `pipeline-transcripts`, Apify webhook, cron sweep every 10 min | `pipeline_videos` | `pipeline_transcripts`, `pipeline_apify_runs`, spend | `pipeline-takeaways`, `pipeline-keywords` queues |
| `takeaways` | queue `pipeline-takeaways`, cron sweep | `pipeline_transcripts` | `pipeline_takeaways`, its `pipeline_analysis_runs` rows, spend | `pipeline-checker` queue |
| `keywords` | queue `pipeline-keywords`, cron sweep | `pipeline_transcripts` | `pipeline_keywords`, its `pipeline_analysis_runs` rows, spend | `pipeline-checker` queue |
| `checker` | queue `pipeline-checker`, cron sweep | takeaways, keywords, transcripts | `pipeline_verdicts`, its `pipeline_analysis_runs` rows, spend | — |
| `recap` | cron every 5 min | published views, reader settings and follows | `daily_briefings` rows (the reader's recap history) | — |

Each queue is named after its only consumer (its inbox). Cloudflare Queues allow one consumer per queue, so a producer sends one message to each inbox that needs it.

### Messages

```ts
type PipelineMessage =
  | { v: 1; type: 'video.found'; videoId: string }
  | { v: 1; type: 'transcript.ready'; videoId: string }
  | { v: 1; type: 'drafts.ready'; videoId: string; kind: 'takeaways' | 'keywords'; version: string };
```

A consumer validates every message, acknowledges messages it cannot use, and re-checks the database before doing work. Messages never carry content.

## Data

All tables live in `public` with a `pipeline_` prefix, row-level security on, no policies, and no grants to `anon` or `authenticated`. Only the service role reads or writes them. Migrations are in `pipeline/db/migrations/` and are applied once, in order, through the Supabase Management API.

- `pipeline_services` — switch, monthly budget and settings per service.
- `pipeline_channels` — followed YouTube channels for the pipeline (data, not code). Adding a channel is one row.
- `pipeline_videos` — one row per discovered video: ID, channel, title, URL, publish time, Shorts hint.
- `pipeline_transcripts` — one row per video: status (`requested`, `ready`, `no_captions`, `short`, `failed`, `unavailable`), retry schedule, Apify run, language, duration, numbered `segments` (`[{ "i": 1, "start": 12.3, "text": "…" }]`), counts and SHA-256 of the joined text.
- `pipeline_apify_runs` — one row per Apify run: video IDs, status, dataset, usage cost, processed time.
- `pipeline_spend` — one row per paid call or run: service, provider, reference, USD. `pipeline_month_spend(service)` sums the current UTC month.
- `pipeline_analysis_runs` — one row per (service, video, version): status, lease, retry schedule, model, cost, error.
- `pipeline_takeaways` — up to 10 per video and version: text, cited segment range, quote inserted by code, start time.
- `pipeline_keywords` — per video and version: name, kind, relevance, cited segments.
- `pipeline_verdicts` — checker result per item and checker version: `pass`, `borderline` or `fail`, confidence, reasons, optional owner decision, and `decision_reason` when the checker decided for the owner (`expired, low confidence`).
- `pipeline_owner_review_queue` — private admin queue for undecided borderline verdicts on active versions. The queue reads the exact cited transcript segments and records the owner's decision on the verdict. It drains itself: on its 10-minute schedule and after each batch, the checker rejects any item nobody decided within `settings.reviewMaxAgeHours` (24), and the oldest items while more than `settings.reviewQueueCap` (5) wait. Those are never published and keep the reason `expired, low confidence`; an owner decision made first wins.
- `pipeline_published_takeaways`, `pipeline_published_keywords` — views of the active versions that passed, or that the owner approved.

## Accuracy rules

- **Takeaways.** One structured call per transcript reads the whole video as numbered segments and returns up to five takeaways ranked by usefulness, each citing a contiguous range of at most eight segments. Very long transcripts are split into parts handled at the same time, followed by one short call that picks the best five. Code inserts the quote from the cited segments. Since `tk3` the call asks for up to seven drafts, keeps the speaker's hedges ("I think", "reportedly"), names a speaker only when the source shows who is talking, and code applies the checker's number and name rules before saving: a citation is widened by one segment when that brings in a missing number, and drafts that still break a rule are dropped, with the reasons in the job log.
- **Keywords.** One structured call returns names of people, organizations, products, places and topics with the segments that mention them and a relevance score. Code keeps only names found word for word in a cited segment, merges duplicates and keeps the 15 most relevant.
- **Rules before AI.** Every number and currency amount in a takeaway must appear in its cited segments. A capitalized name must appear in the video: in or near the cited segments, in the title or channel, or elsewhere in the transcript; names found only elsewhere are shown to the AI check with where the video gives them (checker `ck4`). Qualifier and unit synonyms count as the same ("over" and "more than", "Hz" and "hertz"). Failing items are marked `fail` without an AI call.
- **One independent check per video and kind.** A model from a different family than the drafter reviews all items at once against their cited segments: supported, unsupported or uncertain, with a confidence. Since checker `ck5` the confidence is how likely the item is accurate, which is what the owner's 4 December rule is about: unsupported is `fail`; any other item at `settings.passConfidence` (0.5) or more is `pass`; only items below it are `borderline` and go to the owner. (Up to `ck4` the confidence was in the verdict itself, so every uncertain item went to the owner.) Keyword checks see each cited passage centred on the keyword.
- **Shorts are skipped.** Videos of 180 seconds or less, or with a `/shorts/` link, get status `short` and no analysis.
- **Measured, not assumed.** A fixed test set of saved videos with human labels compares versions on accuracy, coverage, cost and time before `activeVersion` changes.

## Budgets during the comparison

The founder kept total monthly spending at $20. The current pipeline keeps its own $18 operating stop until it is switched off. The new services share $2 a month: transcripts $0.40, takeaways $1.00, keywords $0.10, checker $0.50. Raising a budget is a one-row change.

## Running and changing a service

- Code: `pipeline/services/<name>/`, shared helpers in `pipeline/shared/`, tests next to each service. `npm run check` in `pipeline/` runs typecheck and tests with no network.
- Deploy: `npx wrangler deploy -c services/<name>/wrangler.jsonc` from `pipeline/`. The `Pipeline services` workflow tests every change and deploys only the services whose files changed. The current pipeline's release workflow ignores `pipeline/`.
- Switch on or off: update `pipeline_services.enabled` for that service. Nothing else pauses.
- Secrets: `SUPABASE_SECRET_KEY` for every service, `APIFY_TOKEN` for transcripts, `OPENROUTER_API_KEY` for takeaways, keywords and checker. Never in Git.

## Phases

0. Decisions and lighter working rules recorded.
1. Discovery and Transcripts run beside the current collection on the three pilot channels.
2. Takeaways, Keywords and Checker run on the same videos; the test set compares old and new.
3. Reader cards and the daily recap read the published views; the old workers are switched off and removed.

## Readers (phase 3, 8 December)

- **Switch.** `pipeline_services.recap.enabled` decides whether readers see Pipeline v2. Off: the website shows the old archive as before.
- **Cards.** `GET /api/reader-videos` returns the reader's followed YouTube channels that are in `pipeline_channels`, their videos, and only published takeaways and keywords. A v2 result replaces the archived takeaways for the same video and keeps the card's identity (saved and read-later marks). Transcripts load on request.
- **Daily recap.** The `recap` service writes one `daily_briefings` row per reader and local day, within five minutes of the reader's delivery time, so history, export, deletion and reminders keep working. Up to five topics (one per video, ranked by the reader's interests), each takeaway with its transcript quote and a timestamped link. Videos that missed an earlier recap join the next one as late arrivals. No model call and no spend.

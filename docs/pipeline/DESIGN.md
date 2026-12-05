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
8. **Versions side by side.** Analysis rows carry a `version`. A new prompt or model runs as a new version on the same videos; `settings.activeVersion` decides what readers see.

## Services

| Service | Trigger | Reads | Writes (owns) | Sends to |
|---|---|---|---|---|
| `discovery` | cron every 15 min | `pipeline_channels` | `pipeline_videos`, channel check fields | `pipeline-transcripts` queue |
| `transcripts` | queue `pipeline-transcripts`, Apify webhook, cron sweep every 10 min | `pipeline_videos` | `pipeline_transcripts`, `pipeline_apify_runs`, spend | `pipeline-takeaways`, `pipeline-keywords` queues |
| `takeaways` | queue `pipeline-takeaways`, cron sweep | `pipeline_transcripts` | `pipeline_takeaways`, its `pipeline_analysis_runs` rows, spend | `pipeline-checker` queue |
| `keywords` | queue `pipeline-keywords`, cron sweep | `pipeline_transcripts` | `pipeline_keywords`, its `pipeline_analysis_runs` rows, spend | `pipeline-checker` queue |
| `checker` | queue `pipeline-checker`, cron sweep | takeaways, keywords, transcripts | `pipeline_verdicts`, its `pipeline_analysis_runs` rows, spend | — |
| `recap` | phase 3 | published views + reader follows | daily recaps | — |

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
- `pipeline_verdicts` — checker result per item and checker version: `pass`, `borderline` or `fail`, confidence, reasons, optional owner decision.
- `pipeline_published_takeaways`, `pipeline_published_keywords` — views of the active versions that passed, or that the owner approved.

## Accuracy rules

- **Takeaways.** One structured call per transcript reads the whole video as numbered segments and returns up to five takeaways ranked by usefulness, each citing a contiguous range of at most eight segments. Very long transcripts are split into parts handled at the same time, followed by one short call that picks the best five. Code inserts the quote from the cited segments.
- **Keywords.** One structured call returns names of people, organizations, products, places and topics with the segments that mention them and a relevance score. Code keeps only names found word for word in a cited segment, merges duplicates and keeps the 15 most relevant.
- **Rules before AI.** Every number, currency amount and capitalized name in a takeaway must appear in its cited segments. Failing items are marked `fail` without an AI call.
- **One independent check per video and kind.** A model from a different family than the drafter reviews all items at once against their cited segments: supported, unsupported or uncertain, with confidence. `pass` needs supported with confidence ≥ `settings.passConfidence`; uncertain or lower confidence is `borderline` and goes to the owner; unsupported is `fail`.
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

### Reader and recap preparation

`pipeline_services.enabled` on the `recap` row selects the published views for both surfaces. The row starts off. Enable it only after the comparison and switch decision. To roll back, set the same row back to `false` and reload the reader. A daily claim keeps its inputs across lease retries, and saved days keep their original wording and citations across either change.

The pilot matches followed YouTube sources by canonical channel ID or a stored resolution for the same source URL. Reader cards can show newly discovered v2 videos and reuse the IDs of matching archive cards. The daily scheduler still delivers at the existing cutoff. In v2 mode it admits only eligible published findings available by that cutoff, records item and checker versions with exact quotes, and keeps legacy inputs for sources outside v2. Feed discovery is shown as partial coverage. The separate v2 self-check and retiring the old Workers remain phase 3 work.

Migration `0002_pipeline_reader_snapshots` requires the existing workspace and daily briefing schema. Rehearse it with both generations before applying. Release the compatible website and briefing Worker with the `recap` row still off before considering a switch.

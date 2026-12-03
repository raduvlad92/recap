# Three-channel YouTube collection · December 2, 2026

## Production audit

The read-only snapshot at 16:44 UTC covered all 23 completed hourly frames from December 1 at 18:00 UTC through December 2 at 16:00 UTC. Production was active on `5487caa36ac5b3ef63916a42e5a5b31a06c03703`, epoch 13, with all three channels checked in every frame. The pilot had `proof_day=2026-12-01` and `recurring=false`.

Each cell reports new discoveries / timed transcripts saved. UTC slot ranges include every hourly slot.

| UTC slots | TechLinked | ShortCircuit | GamersNexus | Provider outcome |
| --- | --- | --- | --- | --- |
| Dec 1 18:00 | 0 / 0 | 0 / 0 | 0 / 0 | ShortCircuit and GamersNexus launched. Their interim usage observations were zero while running. TechLinked had already used its admission. |
| Dec 1 19:00 | 0 / 0 | 3 / 3 | 3 / 3 | The same two jobs settled and imported. No extra launch. |
| Dec 1 20:00–23:00 | 0 / 0 | 0 / 0 | 0 / 0 | The daily admission prevented repeat launches in each slot. |
| Dec 2 00:00–16:00 | 0 / 0 | 0 / 0 | 0 / 0 | Each channel reported `pilot_proof_review_pending` in each slot. No new supplier charge. |

| Channel | Apify run | Settled USD | Exact timed archive results |
| --- | --- | ---: | --- |
| ShortCircuit | `p7P8Fg6kMngvzzV00` | 0.015900 | `rowcC_eAUyk` (272 cues), `NlZjeaI-GaY` (485), `Q4omv56mTnY` (467) |
| GamersNexus | `9meGVJBPzJarQ0V2A` | 0.015900 | `6UtaGcy2Q2U` (1,011 cues), `S_heizZNnrc` (763), `qo9NYpDJkSo` (828) |
| TechLinked, before the audited slots | `rmoQH1SC0MNzgMqtp` | 0.010600 | `5Ea2LyiryRY` and `MhZzeAMprK8` were already in the archive. |

Apify run and dataset GETs independently matched the three settled charges, build `0.0.340`, exact channel IDs and one caption track per returned video. No pilot archive duplicate was found by canonical YouTube video identity. The ShortCircuit result was bounded to the three newest eligible results, leaving the two older known uploads outside this result. The TechLinked run started at 00:01 UTC, before the known 03:21 UTC upload. The two later launches took 75 and 107 seconds to finish on Apify. Their next-slot read imported the same runs, with no paid retry.

The December ledger initially showed **$0.04 settled** ($0.042400 Apify and $0 OpenRouter), **$7.19 committed** ($7.192927191, including $7.150527191 unresolved), against the **$18.00 operating stop** and **$20.00 hard cap**. The stop reported active capacity and no December refusal.

## Candidate schedule

The checked pilot's one daily discovery per channel becomes due at **19:00 UTC**. The comparison uses 14 complete Berlin recap windows from November 18 at 08:00 through December 2 at 08:00. The three public Atom feeds each returned HTTP 200 and 15 entries, with the oldest entry before the window. Matching channel IDs and distinct video IDs gave 24 published uploads (10 TechLinked, 8 ShortCircuit, 6 GamersNexus). [TechLinked RSS](https://www.youtube.com/feeds/videos.xml?channel_id=UCeeFfhMcJa1kjtfZAGskOCA) · [ShortCircuit RSS](https://www.youtube.com/feeds/videos.xml?channel_id=UCdBK94H6oZT2Q7l0-b0xmMg) · [GamersNexus RSS](https://www.youtube.com/feeds/videos.xml?channel_id=UChIs72whgZI9w6d6FhwGGHA)

Each upload goes to the first modeled launch at least five minutes after its publication. The readiness estimate adds 75 minutes for the next hourly collection read and a provisional 15-minute analysis allowance. Scores compare readiness with the first 08:00 Berlin cutoff after publication and that cutoff's preceding review evening. No exact review hour was supplied, so both 21:00 and 22:00 Berlin are shown. The same ranking holds with a 90-minute lead time for the 22:00 review.

| Daily discovery UTC | Ready for next 08:00 recap | Ready by 21:00 Berlin | Ready by 22:00 Berlin | Discovery reservations/day |
| --- | ---: | ---: | ---: | ---: |
| **19:00 · selected** | **10/24 (42%)** | 0/24 | **10/24 (42%)** | $0.06 |
| 20:00 · original proposal | 10/24 (42%) | 0/24 | 0/24 | $0.06 |
| 18:00 · best by 21:00 review, tied with 17:00 | 2/24 (8%) | 2/24 (8%) | 2/24 (8%) | $0.06 |
| 22:00 · best later evening capture, tied with 23:00 | 14/24 (58%) | 0/24 | 0/24 | $0.06 |
| 05:00 · best single slot for the morning cutoff | 24/24 (100%) | 0/24 | 0/24 | $0.06 |
| 19:00 and 05:00 · budget comparison | 24/24 (100%) | 0/24 | 10/24 (42%) | $0.12 |

19:00 UTC moves the same ten eligible uploads (2 TechLinked, 6 ShortCircuit, 2 GamersNexus) one hour earlier than 20:00. Modeled readiness is 21:15 Berlin in this winter window. A 19:00 slot plus three $0.005 caption fallbacks reserves $0.075 per day, leaving $0.025 of margin against the $0.10/day comparison. Two daily slots use $0.12 before captions, so they cannot fit that ceiling. This estimates timing from publication. It assumes the bounded supplier result returns the video and the transcript and analysis succeed. The six actual transcripts and the separate failed analysis proof are the live evidence.

An eligible later slot can still launch if the first is missed. Hourly checks continue to reconcile admitted runs and service caption work. The three-item result, per-channel UTC-day uniqueness, $0.020 discovery reservation and existing financial limits are retained. The next daily discovery covers uploads published after the evening run within the supplier's result bound.

During the checked release, the pilot scope must be attached to the new serving release and epoch using `restore_hourly_youtube_pilot_checked`. Confirm the live checkpoint and use the exact before image and new revision under the serving control lock. Record the applied statement and rollback rehearsal here before counting production activation as verified. Acceptance uses the scheduled launch and its next hourly reconciliation, with source checks, provider receipts, timed archive yield and duplicate checks for all three channels.

## Four historical caption gaps

| Video | Retained ingestion evidence |
| --- | --- |
| `mrC4CFnI0wE` · Waveform | Apify run `uvoPnqcEaeWgVsFVl` settled $0.0040 and had `response_too_large` when reading the dataset. Its current run lookup returns 404. |
| `VxWBurzaVMs` · WAN Show | Apify run `9sS8tiFxGzp6FIO7t` settled $0.0040. No transcript is in the archive, and Apify now returns 404 for that run. |
| `AnvSVZM96MY` · Techquickie | The native caption response was invalid. Both paid fallback requests were blocked by `collection_budget_exhausted` before launch. |
| `-022Lx7u4sw` · Linus Tech Tips | The native caption response was invalid. Both paid fallback requests were blocked by `collection_budget_exhausted` before launch. |

The current public watch player returned a matching playable video and an English automatic caption track for each of the four IDs. The exact timed-text URLs returned HTTP 200 with empty bodies. The evidence supports a retrieval gap. The videos are outside the three-channel automatic pilot.

## Analysis proof outcome

The installed proof accepts one to ten videos. This wave froze one exact regular transcript per channel, all three recent enough to qualify: `MhZzeAMprK8`, `rowcC_eAUyk` and `qo9NYpDJkSo`. The no-network estimate was $0.319062 base or $0.502240 under stress, plus a $0.10 next-call reserve, under the existing $0.75 ceiling. The production wave used the serving release and closed at 16:47:02 UTC.

Three calls settled for **$0.10** ($0.10271086), with $0 unresolved. The first recap proposed three claims. Every one added unsupported detail to an otherwise supported quote: the issuer of a takedown notice, appeal plans and attribution, and the ordering and gaming impact of an SSD hotfix. The checker withheld all three. The runner stopped at `automatic_recap_empty_requires_review`. The December 3 reconciliation matched one empty terminal-failure review row to this exact proof session. The other five tasks stayed unstarted. Automatic analysis remains off.

# Pipeline v2 phase 2 comparison

**Recommendation.** Keep `tk2` takeaways, `kw1` keywords and `ck3` checking active in the shadow pipeline. Keep serving readers from the existing pipeline. On the nine matching videos, `tk2/ck3` yielded 17 source-supported takeaways versus 9 from #100 and 13 from `tk1/ck1`. Its provider cost averaged $0.036 per video versus $0.144 for the old pipeline. The latest checker still let through an ambiguous price, unstable names and material changes in qualification. Phase 3 also needs to prove reader cards and the daily recap on a fresh recurring cohort.

## Same-video comparison

Read-only production snapshot through **5 December 2026, 05:55 UTC**, from the batch introduced by [#102](https://github.com/raduvlad92/recap/pull/102), main `658a91c`. The [fixed test set](PHASE-2-TEST-SET.json) freezes the first ten captioned public videos, with four from TechLinked and three each from ShortCircuit and Gamers Nexus. Nine have a matching legacy archive entry by exact YouTube URL. The recently uploaded TechLinked video `LNDYaNO69EU` had no legacy archive match at the cutoff. The flagged Short `z2pKbYKWgDs` had no v2 transcript and is outside the labelled comparison.

The table uses the **nine paired videos**. An item is eligible when it was in the old reader archive or would appear under the specified v2 version pair's published-view rules. Accuracy is the share of those items independently labelled supported. Coverage counts all eligible items, including ones the review found flawed.

| Output | Takeaway accuracy | Takeaways/video | Keyword accuracy | Keywords/video | Mean provider cost/video | Median time to first eligible item of both kinds |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Old [#100](https://github.com/raduvlad92/recap/pull/100) + [#97](https://github.com/raduvlad92/recap/pull/97) | 9/14 (64%) | 1.56 | 92/135 (68%) | 15.00 | $0.1444 (9) | 65 h 12 m 46 s (9) |
| v2 `tk1/ck1` | 13/16 (81%) | 1.78 | 96/99 (97%) | 11.00 | $0.0514 (9) | 5 m 22 s (6) |
| v2 `tk2/ck2` | 15/19 (79%) | 2.11 | 55/63 (87%, 6 videos) | 10.50 (6) | $0.0373 (6) | 18 m 28 s (5) |
| v2 `tk2/ck3` | 17/23 (74%) | 2.56 | 99/108 (92%) | 12.00 | $0.0361 (9) | 28 m 45 s (9) |

- On the **same six** with `ck2` keyword receipts, eligible keywords were 90 old, 61 with `ck1`, 63 with `ck2` and 66 with `ck3`. Supported counts were 61, 58, 55 and 59 respectively. All v2 comparisons use the same `kw1` drafts. On these six, the full provider costs were $0.1632, $0.0539, $0.0373 and $0.0382 per video in that order.
- Across **all ten** v2 videos, `tk1/ck1` yielded 18 takeaways with 15 supported, `tk2/ck2` yielded 24 with 18 supported, and `tk2/ck3` yielded 28 with 20 supported. Videos with at least one eligible takeaway increased from 7 to 9 to 10. Videos with at least one **supported** takeaway increased from 6 to 7 to 8. The active shadow views returned 28 takeaways and 122 keywords, with 1 takeaway and 5 keywords held as borderline outside those views.
- `ck1` had 111 stored keyword passes across ten at the audit cutoff. #102 quotes 98 in its initial run narrative. The comparison uses the retained row-level snapshot. `ck2` had 43 verdicts against `tk2` and another 10 against `tk1`. The table uses only the requested draft/checker pairs.

## Cost and publication clocks

**Provider cost.** Old analysis cost is the sum of actual settled calls linked through the two automatic task sessions for each matched archive entry. All 103 linked calls carried actual charges, totalling $1.244824 across nine videos. The collection component allocates each matching provider-reported source check over its retrieved video count, for $0.054400 attributed to the nine videos. This allocation is an estimate. v2 adds the recorded generation and relevant checker runs to $0.004 per video from the single $0.04 Apify batch. Full v2 means on all ten were $0.0506 for `tk1/ck1` and $0.0350 for `tk2/ck3`. The v2 ledger had $0.879329 in actual spend across both drafts and all checker passes and rechecks. The comparison added $0. Hosting and shared overhead are outside these provider-cost figures.

**Time.** For the old reader archive, the clock starts at the matching source check and ends at the later of the first matching keyword approval and the #100 takeaway approval. Eight takeaways came from a historical replay. The one post-cutover video with both kinds, `WH54tnYSKes`, had its first takeaway in 1 m 11 s and first keyword in 1 m 35 s from the source check. For v2, the clock starts at `pipeline_videos.discovered_at` and ends at the later of the first eligible takeaway and keyword verdict times. Missing output leaves the combined clock censored. `ck2` and `ck3` ran later on the existing batch, so their times include time waiting for the experiment and the checker sweep. On the paired set, median time to the first eligible takeaway alone was 5 m 11 s, 17 m 50 s and 28 m 15 s for `tk1/ck1`, `tk2/ck2` and `tk2/ck3` respectively. The old replay and v2 startup batch do not establish normal upload-to-publication speed. v2's timestamps measure when database outputs qualified. Reader publication and daily recap delivery for v2 are still phase 3 work.

## How the labels were made

1. Freeze the first 10 ready transcripts by public video ID, numbered segment count and SHA-256 of segment text joined with newlines. All 369 segment positions were contiguous and all ten hashes recomputed. The nine legacy caption hashes are recorded separately. The collection tracks differ, so the comparison uses exact video identity and each pipeline's own citation evidence.
2. A single reviewing agent scanned the numbered transcript segments for story boundaries and read the complete spans for two important reference takeaways and five reference keywords per video before scoring outputs. Labels use paraphrases, segment ranges and names. The set covers attribution, competing accounts, speech-to-text ambiguity, precise units, product testing and sponsor or incidental mentions. The founder supplied no labels. The test set comes from videos used to develop the prompts, so a fresh cohort is still needed for a holdout.
3. Review each old published item and the union of v2 eligible items against its citation or nearby context and the topic in the saved transcript. For old takeaways, match reader highlights to the approved `system:takeaway-confidence` proposal on the current caption revision and review its evidence quote. For keywords, match the archive labels to current-revision `system:keyword-confidence` approvals and inspect archived caption context. For v2, inspect each output's numbered citation and its context. Grade every material clause, number, unit, qualification and attribution. Keywords need a stable, substantive name or topic. Incidental mentions and redundant aliases reduce usable precision. Keyword kind is excluded from the shared score because the old reader archive stores labels without the v2 kind taxonomy.
4. Every eligible item starts as supported only if its evidence meets that rubric. The test file records exceptions as **C** for insufficient evidence or context, **Q** for changed scope, qualifier or attribution, **U** for ambiguity, **P** for a passing mention, and **D** for a duplicate or redundant alias. Uncertain items remain in the precision denominator. The agent assessed what the captions support and their usefulness as reader copy. The study does not validate the creators' claims independently.

The reference labels are deliberately sparse. For an optional coverage check, count a reference only if a supported eligible item captures the whole point or a specific keyword alias listed in the fixture. The old cohort hit 1 of 18 takeaway labels and 19 of 45 keywords. Over all ten, `tk1/ck1` hit 5 of 20 and 29 of 50. `tk2/ck2` hit 5 of 20 and 16 of 30 checked keyword labels. `tk2/ck3` hit 6 of 20 and 28 of 50. These are landmark hits rather than exhaustive recall. Matched eligible output counts are the primary coverage measure.

## Why this stays in shadow

- `tk2/ck3` yielded eligible bullets on all three Gamers Nexus videos, with supported findings on two after `tk1/ck1` yielded none. Its only eligible bullet on the antitrust clip blurred a prediction about future proceedings. The Fosi video also had an eligible v2 bullet with no fully supported bullet under this rubric. The checker accepted an implausible retail price transcribed as a decimal on the TCL review and treated inconsistent personal-name spellings as definitive elsewhere. It also withheld the Soma Pro name on the chair video even though the public title and the setup prompt agree on it.
- Before a reader switch, demonstrate on an unseen, ordinary scheduled cohort that accepted findings preserve sources, uncertainty and units, including a full-transcript check for contradictory context as required by the 4 December publication decision. Compare database eligibility and actual reader-card and daily-recap delivery against the existing pilot using the same clock. The stored replay is sufficient to choose a shadow default and identify the accuracy gaps to address.

## Per-video receipt

Each cell gives **supported/eligible takeaways · supported/eligible keywords**. A dash marks an absent archive match or an unrun keyword checker. Zero eligible items on a completed leg are shown as 0/0.

| Video ID | Old | `tk1/ck1` | `tk2/ck2` | `tk2/ck3` |
| --- | --- | --- | --- | --- |
| `5Ea2LyiryRY` | 1/2 · 9/15 | 3/3 · 13/13 | 3/3 · — | 3/3 · 15/15 |
| `bqzkO9C5rIw` | 1/1 · 12/15 | 1/2 · 11/11 | 1/2 · — | 1/3 · 11/13 |
| `LNDYaNO69EU` | — | 2/2 · 12/12 | 3/5 · — | 3/5 · 12/14 |
| `x8bz5FTpo-Q` | 2/2 · 10/15 | 5/5 · 14/14 | 4/4 · — | 5/5 · 14/14 |
| `6UtaGcy2Q2U` | 0/1 · 12/15 | 0/0 · 14/14 | 0/0 · 13/13 | 0/1 · 13/13 |
| `ou2hxM9-zIE` | 1/2 · 13/15 | 0/0 · 13/14 | 4/4 · 11/12 | 4/4 · 14/15 |
| `S_heizZNnrc` | 1/1 · 9/15 | 0/0 · 9/9 | 1/2 · 8/8 | 2/3 · 7/7 |
| `NlZjeaI-GaY` | 0/1 · 7/15 | 2/3 · 10/11 | 2/2 · 8/11 | 1/1 · 10/12 |
| `rowcC_eAUyk` | 2/2 · 13/15 | 2/2 · 8/8 | 0/1 · 9/10 | 1/2 · 10/11 |
| `WH54tnYSKes` | 1/2 · 7/15 | 0/1 · 4/5 | 0/1 · 6/9 | 0/1 · 5/8 |

Reproduce the counts from the [fixed test set](PHASE-2-TEST-SET.json). Positions are one-based. Old positions follow the archive arrays and the matching approved recap proposal. v2 takeaways use `position`; `kw1` keyword positions follow ascending `pipeline_keywords.id` for each video. Join verdicts by item type, item ID and checker version using the [published-view predicates](../../pipeline/db/migrations/0001_pipeline_foundation.sql). The cost and timing sources are `pipeline_analysis_runs`, `pipeline_apify_runs`, `pipeline_spend`, `reader_collection_checks`, `admin_analysis_reviews`, `automatic_content_tasks`, `keyword_learning_requests` and `reader_content_analysis_calls`.

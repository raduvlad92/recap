# Video draft grounding

## Settled TechLinked baseline, 2 December 2026

The original proof produced three candidate takeaways from one transcript. All three cited verbatim excerpts, and the independent checker withheld all three. Each takeaway combined supported material with unsupported detail.

| Candidate | Supported atoms | Insufficient atoms | Missing from the cited span |
| --- | ---: | ---: | --- |
| 1 | 2 | 1 | Who issued the takedown notice |
| 2 | 1 | 1 | Who attributed or planned the appeal |
| 3 | 1 | 2 | The hot-fix sequence and the gaming impact |

The draft request exposed the full transcript window and asked for the takeaway and supporting excerpt together. Exact quote validation checked that the excerpt occurred in the window. It did not prevent the model from including other detail in the takeaway. The repair will select a transcript span first and constrain the takeaway to that span before the existing independent check.

The submitted keyword proposals currently check for a label in the whitespace-normalized transcript and locate the evidence span independently. An exact label can fail to appear in its proposed quote. The comparison will use exact matches in each proposal's own cited span and record proposal count per video before and after. The stopped TechLinked wave never reached keyword generation.

The three retained calls settled at $0.10271086, or $0.10 to the cent. This read-only comparison spent $0.00. December month-to-date settled spend was $0.19 with $7.30 committed against the $18.00 operating stop and $20.00 hard cap.

## Offline evaluation, 2 December 2026

The proof wave remains held. The spot check found four source-support gaps, and the new takeaways have no independent checker verdicts. The retained TechLinked receipts replayed through the unchanged checker validator and confirmed the historical result of **0/3 passed**.

| Measure | Result |
| --- | --- |
| Structural retention | **26/30 slots (86.7%)**. Four slots yielded no useful standalone takeaway. All 26 proposed takeaways passed the structural quote and quantity checks. This is measured before independent checking. |
| Independent checker | **0/26 evaluated** for the new takeaways. The development credential was unavailable. |
| Manual spot check | **4/20 insufficiently supported**. Even if all six unsampled takeaways pass, at most **22/30 slots (73.3%)** survive this review. |
| Exact keyword citation | **150/150** of the source-derived proposals were already exact within their cited span. All ten videos retained **15/15** after tightening the check. Three negative controls rejected a normalized-only match, a label absent from its own quote and a partial word. |
| Spend | **$0.00 new**. The previously settled **$0.10271086** is excluded from the development evaluation. |

Five saved pilot transcripts and five additional saved archive transcripts cover four TechLinked, four ShortCircuit and two GamersNexus videos. The replay verifies each transcript hash. It proposes up to two verbatim spans per third, then evaluates up to one assistant-authored takeaway per third using only its selected span for positive evidence. The 30 slots are the retention denominator, including omissions. The review takes the first 20 structurally valid cases in a fixed source-hash order. The same assistant drafted and reviewed them. Nearby text was read for conflicts and missing qualifications. Full-transcript vetoes and fresh model generation and verification remain unmeasured.

| Sample case | Finding |
| --- | --- |
| 8.3 | The takeaway identifies the reviewed device as a router. The cited wording compares it with a typical router and does not resolve the device's identity. |
| 4.1 | The takeaway characterizes a console feature as unresolved. The binding ends at the question and omits the explicit answer in the following sentence. |
| 9.2 | The takeaway lists available colors and omits the limited-quantity caveat in the next sentence. |
| 9.3 | The takeaway reports a tolerance without the following clarification that the number is the lower limit. |

The keyword comparison uses focused literal-name mining on the saved transcripts. It measures citation binding. Fresh keyword generation, naming relevance and missed names remain unmeasured. The archive inputs had no line breaks, so the normalized-only behavior was exercised with a separate control.

The [local replay runner](evidence/replay-video-draft-grounding.mts) accepts the private pilot and archive manifests, the three historical receipts, the frozen takeaway picks, and a fresh output path for the private spot-check worksheet. Its standard output contains aggregate results and input hashes. The worksheet contains exact quotes and is kept under `.local/flow4-eval-20261202/` with the frozen picks. Compile using `esbuild` with `--bundle --packages=external --platform=node --format=cjs` and run with Node 22.

## Combined release and production evaluation

Video analysis now selects exact transcript spans before writing takeaways. The selector looks for the named subject, the answer to any quoted question and material qualifications. The writer receives only those spans. The worker attaches the selected quote, and the independent checker still controls which claims pass. Keyword proposals require their label to match their own original citation.

The PM replaced the development evaluation with one production proof capped at $0.75. Drafts remain in private review. PR #83 carries the #80 collection fix and the #84 reader coverage wording in one release. After #78, RB1 and the separately approved HTTP lease fix, verify database and disk headroom and save a backup. The December 3 release window ends at 18:30 UTC. Journal migration `20261202202017` once at SHA-256 `1f8b58fee139f4e41ea967cb15d2688404d9aeddea36ac9d79d75195e9ccdf23`, then verify the checked deployment and reattach the existing three-channel scope once. [Collection release details](YOUTUBE-PILOT-RSS-DISCOVERY-2026-12-02.md#release)

Freeze eligible, unattempted transcript revisions on the accepted release and size the whole wave within the cap, allowing for each full next-call reservation. Use the existing [manifest-bound proof runner](CAPPED-VIDEO-ANALYSIS-PROOF-2026-11-26.md). Count all proposed claims, including those withheld, and require an independent pass for at least 80%. Manually compare every kept claim with its exact quote and relevant surrounding transcript. Require zero unsupported details. Report the keyword proposal counts per video before and after the exact-citation filter using the same receipts. If any gate fails, stop and report the failing claims and quotes to the PM. If all pass, open the automatic-analysis enablement PR for the existing three pilot channels.

## Verification budget and quote qualifications, 3 December 2026

The production proof on `55bb958` accepted 8 of 11 proposed claims at the atomic check and stopped the third video before the context veto. Four claims entered held review. The wave settled $0.49184316 and published nothing.

Video recap admission now budgets the complete billable plan before any draft call, including the independent checks, context veto and full $0.10 reservation for each dispatch. The existing session and $0.30 task ceiling still apply. Multi-window transcripts get one proposed takeaway so the checker can verify it against the entire transcript. If the plan exceeds the session ceiling, the recap is skipped before spending. A draft retry may use only the room left after preserving the remaining verification budget.

The local quote gate checks recognizable names and numeric qualifiers. When a number loses its qualification, a complete sentence from the cited span can replace the paraphrase and proceeds through the same independent verification. The checker prompt also requires literal names, complete numeric phrases and the product, division or test scope of a judgment.

The $0 replay rejected two of the flagged claims at the local name gate, preserved the saved checker veto for the broadened GPU judgment, and restored the petition count's exact quoted sentence. Seven prior checker positives were unchanged. The eighth was the corrected literal sentence and passed offline source review; its new wording still needs a fresh independent verdict. The original structural replay stayed at **26/30** on identical inputs. The budget plan admitted **34/37** currently eligible archive revisions across the three pilot channels, including **14/15** unattempted revisions. All three budget skips were GamersNexus. The tally uses the recap budget plan, independent of keyword eligibility or future source growth.

## Checked pilot enablement, 3 December 2026

The proof on `1144375` settled $0.33743364 on 27 calls, with zero unresolved charges. The independent checker kept three of four proposals. Manual review confirmed all three kept claims. The GamersNexus claim inferred fan distance from the front of a case where its transcript specified distance from the outside. The checker withheld it. ShortCircuit and TechLinked each retained 15 of 15 exact-cited keyword labels. The bounded proof stopped before GamersNexus keyword analysis. The post-proof database was 383.76 MB, with 1,318.19 MB filesystem free and 134.22 MB of WAL.

The PM approved private automatic drafts for the existing TechLinked, ShortCircuit and GamersNexus pilot despite the 75% retention result. The ordinary worker can keep the verified claims from a mixed result and process the separate keyword task even when every takeaway is withheld. Owner review remains required for publication. The extractive fallback is parked for a daily checker pass rate below 60% or takeaways too sparse to be useful.

The native Cloudflare queue uses release-bound sync and claim calls. Reattach the existing collection scope after the checked deployment. The pilot can reserve at most $1.00 per UTC day within the existing per-call, per-task, owner, global and shared monthly gates. The one-time catch-up covers previously unprocessed eligible tasks on pilot videos collected since December 1 and before first activation. Its cumulative ceiling is $1.50 across releases and days. Existing terminal outcomes, paid proof receipts and review rows are retained. The catch-up can fill the other task on a video with one existing task.

At least 300 MB must be free on Supabase's database mount, and the database must be at most 420 MB. The backend checks both before queue work and refreshes the sample during generation. The database also checks its live size before admission. Missing or ambiguous storage data holds work. [Supabase Metrics API](https://supabase.com/docs/guides/observability/metrics)

Before merging the enabling artifact, verify and journal migration `20261203123000` using the checked migration process. After simple read-only deployment checks and checked scope reattachment, inspect the first private drafts, actual catch-up use, per-video costs, checker retention and exact keyword citations. Observe the 19:00 UTC pilot import through ordinary scheduled analysis. The production daily self-check follows that readback.

## Takeaway priority and checker cost, 3 December 2026

The first scheduled catch-up on `1a16b54` produced two takeaways and 45 exact-cited keywords in private review. Both proposed takeaways passed the independent checker and manual review found zero unsupported details. Five of seven tasks completed. One keyword task reached the $0.30 session limit and another reached the $1.00 daily pilot limit. The earlier takeaway task for the GamersNexus case review had its own session and its proposed claim had already been withheld. Total catch-up spend was $0.914251768 with zero unresolved charges.

The scoped queue will claim eligible takeaways first. Keywords for the same video wait while the takeaway is pending or temporarily held by the UTC-day budget. Review, terminal failure and an existing ready recap all satisfy this precedence. Keyword generation still extracts candidates from the original transcript windows. Exact word boundaries determine which candidates can enter the verifier. One checker request judges the shortlisted names with their original passages. It uses the same model, judgments and boundary validation, and all final labels must exactly match their cited text. The takeaway checker separately evaluates each candidate in a small exact transcript window. The independent pass over the full original transcript can still veto any misleading finding. Already-started sessions keep their saved request plan.

| Video ID | Settled production receipts | Prior plan modeled | Candidate modeled | Candidate takeaway slots |
|---|---:|---:|---:|---:|
| `6UtaGcy2Q2U` | $0.27 | $0.30 | $0.11 | 1 |
| `S_heizZNnrc` | $0.24 | $0.32 | $0.12 | 2 |
| `qo9NYpDJkSo` | $0.42 | $0.30 | $0.12 | 2 |
| `rowcC_eAUyk` | $0.10 | $0.15 | $0.10 | 2 |
| `NlZjeaI-GaY` | $0.13 | $0.14 | $0.11 | 2 |
| `Q4omv56mTnY` | $0.16 | $0.20 | $0.11 | 2 |
| `x8bz5FTpo-Q` | $0.12 | $0.15 | $0.10 | 2 |

Settled costs include earlier proof and later catch-up receipts from December 3, including cases with unavailable final drafts. The offline comparison prices both request plans with observed billing from the same day's catch-up. Cost estimates are $0.0992–$0.1176 on the candidate. The replay retained all 45 existing exact labels under their saved checker verdicts. It tests evidence retention and request costs. Fresh verdicts on the assembled passages, actual production costs and the number of acceptable new takeaways remain to be observed.

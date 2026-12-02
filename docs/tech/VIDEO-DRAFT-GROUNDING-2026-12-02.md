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

NEXT: Select spans that include the named subject, the answer to any quoted question and material qualifications. With a development credential, freeze a fresh saved-transcript sample and run both draft stages and the unchanged checker under the $1.00 evaluation cap. Require at least 80% kept, an independent pass for every kept claim, and zero unsupported claims in 20 manually reviewed cases before returning to the PM for a wave decision.

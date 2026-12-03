# December 3 OpenRouter refusal reconciliation

The provider ledger counted 46 unresolved calls from October and November against each December analysis day. Together they reserved $4.025827191. December 3 also had 27 settled analysis calls totaling $0.491843160, leaving $0.482329649 available against each $5 daily limit.

[PR #59’s November read-only review](https://github.com/raduvlad92/recap/pull/59) kept all 46 holds while looking for exact generation identifiers. The December 3 PM decision supersedes that retention outcome for 26 completed text requests with an exact recorded OpenRouter HTTP refusal. Nineteen returned HTTP 404 and seven returned HTTP 400. Each had a $0.10 reservation, no saved provider generation ID, no usage or result, and no positive cost observation. OpenRouter documents that failed attempts incur no model-token charge. [OpenRouter billing policy](https://openrouter.ai/pricing#pricing-and-fees)

The 26 approved calls were reconciled once at `2026-12-03T10:58:43.271235Z`. Their actual and observed charges are zero. The original reservations, requests and refusal codes remain in the ledger. Twenty other calls remain held at $1.425827191 for this analysis scope. They cover incomplete generations, a network error, a timeout and reservations without a verified outcome. No installed rate, cap, provider policy or runtime flag changed.

| Accounting measure | Before | After |
| --- | ---: | ---: |
| Global daily headroom | $0.482329649 | $3.082329649 |
| Reader daily headroom | $0.482329649 | $3.082329649 |
| December monthly committed across providers | $7.787481211 | $5.187481211 |
| December actual spend across providers | $0.684654020 | $0.684654020 |

The transaction validated the exact 26 calls, their request results, and the $2.60 reduction in monthly commitments. The independent database readback matched the transaction timestamp on all 26 rows and confirmed the 20 remaining analysis holds. Native disposable PostgreSQL 17 rehearsal exercised apply, duplicate rejection and exact reversion. The approved apply SHA-256 is `e8b5f573cafb66b86f269a2580553e4e5b501b683e25a8e1e2779bf94b2a11ed`. The tested revert SHA-256 is `20d620e6f6b813cccc7830076912f714b6e2f880026480a98b04ec7874f4fb51`. Exact IDs and the operator receipt stay in restricted evidence outside Git.

## Next policy review

Keep every unresolved call represented in the financial ledger. Consider charging unresolved reservations to their source day plus a short reconciliation window, such as seven UTC days, while keeping their full amount committed to the monthly gate and the existing unknown-charge retry block until trusted evidence resolves them. A later receipt should be reconciled to its actual billed amount and continue to count against the applicable financial totals. Before approval, model the projected daily headroom on the retained holds, exercise late and ambiguous receipts, and define an actionable alert for ageing holds. This is a proposal for a separate payment-control review.

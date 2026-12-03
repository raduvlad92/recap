# Owner daily pipeline check

The existing five-minute Cloudflare trigger records two readings per UTC day. The morning check runs at 07:20 UTC, after the 07:00 recap deadline. The evening check runs at 20:30 UTC, after the 19:00 discovery and 20:00 import slots. Both readings share one private database row, and duplicate scheduler deliveries preserve the original reading. Neither check starts a collection, analysis, recap, or email job.

| Check | Evidence |
| --- | --- |
| Hourly collection | One completed frame per scheduled slot over the preceding 24 hours, with completion within 15 minutes. A missing, duplicated, or stuck frame is a failure. |
| Evening discovery | One acknowledged run per due pilot channel, linked to the 19:00 frame and its daily pilot reservation. A confirmed zero-due RSS check is an honest quiet result. |
| RSS archive | Every bound upload is matched by exact video identity to a live archive record. An invalid or incomplete RSS target set fails the check. |
| Analysis tasks | Recent eligible archive records have the current-content keyword and recap tasks, an already analyzed revision, or a recorded cap stop. The receipt counts active, capped, and missing work separately. |
| Checker pass rate | Distinct claims from completed checker requests for terminal automatic pilot drafts, matched to the final kept claims by text and quote hash. Recovered requests for the same claim count once. Below 60% fails the check. A zero denominator has no rate. |
| Keyword citations | The task's saved keyword draft count and exact literal matches against the retained source text. |
| Daily recap | The enrolled owner's exact 07:00 cutoff, completed natural frame, finished job, and persisted reader state. Valid quiet, partial, and awaiting-review outcomes are recorded as such. |
| Monthly spend | Current UTC-month spend and commitments, including unresolved holds, against the $18 operating stop and $20 hard cap. |
| Database and filesystem | Database size at or below 420 MB and at least 300 MB available on the database mount. The worker reuses the existing Supabase storage metrics. Missing or ambiguous filesystem data degrades the check. |

`/api/health` reports `pipeline.status` and `pipeline.failingChecks` in active hosting. Health stays HTTP 200 so the deployment controller can distinguish a serving application from a failing check. The response carries only fixed check names. Before both phases have written their first due receipts, or when a later due check is missed, it reports `receipt_missing`. A failed read reports `receipt_unavailable`. The Today view shows a notice only for the enrolled owner when the check is degraded.

The migration creates the private receipt table and service-only read/write functions. It needs no backfill or new credential. Review the exact migration SHA, use the normal checked journal and deployment process, then verify the next naturally scheduled receipt and the matching public health status. Keep the existing external readback. [Supabase Metrics API](https://supabase.com/docs/guides/observability/metrics)

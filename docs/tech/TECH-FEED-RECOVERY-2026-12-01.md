# Tech feed recovery · 1 December 2026

The founder asked to fix archive timeouts, missing recent videos, caption verification and pending takeaways and keywords. The monthly provider limit remains $20, and publication follows existing review decisions.

## Production changes

- Both exact TechLinked archives from November 26 and 28 now have regular format and a false Shorts flag. Exact playable watch canonicals, matching primary player IDs and both runtimes of 665 seconds established the classification. Independent database readback matched the pre-change record fingerprints after reverting those two JSON fields for comparison. Transcripts, dates and annotations were preserved. The next signed-in check should show both in date order in the main feed.
- The scoped Supabase migration-read credential passed the same Management API source digest check as the deploy controller and was stored as the repository Actions secret. One unleased November 26 HTTP frame with a null payload and zero queue invocations moved from queued to uncertain under the serving control lock. Its fingerprint excluding state matched, and the independent drain read returned zero queued, running or expired-running work. The checked main release was submitted once. [GitHub Actions run](https://github.com/raduvlad92/recap/actions/runs/46695551790)
- These changes required $0 in Apify or OpenRouter launches.

## Archive and future upload format

The December 1 feed error corresponds to PostgREST error 57014 on the full-record archive request. The workspace holds 635 rows and about 35 MiB of record JSON. An authenticated-role database probe over the real data took 2.69 seconds for all 635 rows and 0.37 seconds for the newest 24 rows. These are database execution samples.

The candidate reads 24 records per request in date order with an exact timestamp and ID cursor. It displays the first completed page, shrinks a timed-out page without advancing the cursor, preserves loaded records on errors, and reports partial exports. Retaining full records in subsequent pages preserves existing transcript access and hash-bound reader annotations. A metadata-only feed would need a separate trusted annotation projection and lazy transcript/export flow.

Two exact retained Streamers results had matching watch URLs and video IDs, type video, 665-second runtimes and no explicit Shorts flags. The serving adapter now uses that evidence for standard watch uploads above three minutes. Explicit Shorts evidence still wins. Missing or conflicting identity and short runtimes remain unclassified. The separate pinned source Worker image is unaffected. [YouTube Shorts duration rules](https://support.google.com/youtube/answer/15424877)

## Remaining acceptance

- Verify the signed-in feed at the deployed archive fix and check the two recovered cards, the transcript dialog, and a complete export.
- The 70 captioned videos in the recent Tech archive contain timed cues. Available timing and provider tracks establish what was stored. Speech coverage still needs comparison against an independently qualified track. Four recent videos lack transcripts.
- Use the existing checked three-channel pilot and budget stop to prove regular scheduled visibility for TechLinked, ShortCircuit and GamersNexus. The remaining followed channels need a cadence that fits the reader and shared budgets. [Pilot](https://github.com/raduvlad92/recap/pull/46) · [Provider stop](https://github.com/raduvlad92/recap/pull/61)
- Verify accepted worker release, then exercise the paired takeaway and keyword proof under its $0.75 gate. Read back source-bound private drafts and exact owner approvals before claiming reader publication. [Capped proof](https://github.com/raduvlad92/recap/pull/51)

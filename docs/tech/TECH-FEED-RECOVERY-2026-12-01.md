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

## Follow-up release and retained evidence

The two recovered uploads have 263 and 273 English cues. Their normalized transcript SHA-256 values and cue counts match the exact retained Apify datasets. The player matched both 665-second runtimes. This establishes archive integrity for those two delivered tracks. The old run references for two of the four transcript gaps return HTTP 404 on the approved account. The other two have no exact saved provider run reference. A fresh backfill still needs the checked source allowance and should preserve older attempts.

Independent public upload lists returned 12 uploads since November 25 for the three proposed pilot channels. TechLinked had four, ShortCircuit five and GamersNexus three. Two of the 12 were already in the Tech archive. The other ten are definite collection gaps, including two on TechLinked. The most recent TechLinked upload was published at 03:21 UTC on December 1, after that day's single 00:01 UTC discovery admission. The date window and provider result coverage need to be verified on a scheduled run against these known exact upload IDs.

The reviewed build 0.0.340 still resolves under the original Apify account, matches the Actor and reports success. The advertised pricing digest matches. The mutable latest label moved to 0.0.342. The updated readiness check verifies the exact pinned build and its current price without switching builds.

The follow-up release combines the existing checked three-channel source pilot, early provider receipt capture, the $18 operating stop and the manifest-bound $0.75 analysis proof. The schema changes install the controls and keep production generation and expanded discovery behind their own activation steps. Verify all five journal entries in order, then observe an eligible UTC-day source proof and its follow-up tick. For analysis, freeze exact recent regular video/transcript revisions, run the bounded paired proof and exercise the existing explicit review path.

## Production follow-through

[PR #73](https://github.com/raduvlad92/recap/pull/73) passed all seven checks and deployed as `7c931b0`. The real authenticated archive API read 635 unique records in 27 pages. The first two pages took 479 ms and 438 ms. Both recovered videos appeared on page one with saved captions. [Release run](https://github.com/raduvlad92/recap/actions/runs/46698236633)

The encrypted recovery archive fully decoded with `pg_restore`. All five [PR #74](https://github.com/raduvlad92/recap/pull/74) migrations passed the rollback rehearsal, committed together at 17:11:16 UTC and matched their exact Git digests on journal readback. The $18 operating stop is installed under the existing $20 hard cap.

The initial follow-up deployment promoted both Workers and paused at the static asset check. An independent comparison subsequently matched all 70 files. The saved checkpoint then completed through the checked continuation. Production reports `5487caa`, epoch 13, active. Anonymous admin returned HTTP 401. [Initial run](https://github.com/raduvlad92/recap/actions/runs/46700364358) · [Successful continuation](https://github.com/raduvlad92/recap/actions/runs/46702781301)

At 17:35 UTC on December 1, the three-channel scope was enabled for that UTC day and verified against the active release. The capped allowance reserves $2.50 and raises the shared monthly commitment to $7.192927191. The existing per-channel daily uniqueness rule includes TechLinked's earlier discovery for that date. Check the 18:00 and 19:00 UTC slots for exact source yield, charge receipts and duplicates before recurring activation. The activation had created zero scheduled provider admissions at readback.

The ten shortest eligible unattempted transcripts across the pilot bounds passed an offline source-hash check. The current standard routes model both draft types at $0.894771 base and $1.406143 stress for this exact sample. That exceeds the $0.75 proof ceiling before allowing the full next-call reservation. The proof is awaiting an eligible sample that fits. Zero production model sessions were started. The four missing caption tracks and broader speech coverage remain open.

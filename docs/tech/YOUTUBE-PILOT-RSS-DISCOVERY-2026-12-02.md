# RSS-directed YouTube pilot discovery · December 2, 2026

The December 2 recurring slot returned one unseen TechLinked upload and omitted the newer public RSS upload `z2pKbYKWgDs`. It also withheld a full GamersNexus dataset because `6UtaGcy2Q2U` had a date without a time. [Production receipts](https://github.com/raduvlad92/recap/pull/79)

The three-channel pilot reads the exact first-party channel RSS feed at the eligible daily slot. It deduplicates against existing archive identities and submits only the due watch URLs to Apify. It takes up to three per channel, oldest first, and carries surplus and unresolved identities in the source cursor. The existing seven-day discovery window is used to bootstrap from the feed. Already queued uploads remain eligible after they leave that window or the feed. A quiet feed spends nothing. [Apify Actor input](https://apify.com/streamers/youtube-scraper/api/openapi)

The private reservation transaction binds the exact video IDs and RSS timestamps before the provider launch. A later hourly frame can read the original result using those saved targets. Exact channel and video identities are still required. A date-only provider row can use a bound exact RSS timestamp for the same video. Without a trusted exact timestamp, or when two exact dates conflict, the collector withholds the affected row and imports other valid rows. The retrieval log records a partial response. Provider fee settlement remains independent of content acceptance.

## Cost per slot

The retained RSS snapshot and archive identities as of the December 2 19:00 UTC launch yield the following offline comparison. Estimates use the observed $0.0053 per returned captioned row from the same pinned Actor. Actual exact-URL execution fees and yield will be verified after release.

| Channel | Due IDs in the replay | Discovery reservation | Estimated charge |
| --- | --- | ---: | ---: |
| TechLinked | `x4PfvZMjeKw`, `x8bz5FTpo-Q`, `z2pKbYKWgDs` | $0.020 | $0.0159 |
| ShortCircuit | `JSl8hSyi2z8` | $0.020 | $0.0053 |
| GamersNexus | None | $0.000 | $0.0000 |
| **Total** | **4** | **$0.040** | **$0.0212** |

The December 2 live discovery spent $0.0477. The change retains a $0.060 ceiling for three daily discovery reservations, or $0.075 with all three existing caption fallbacks. The pilot envelope, reader caps, $18 monthly operating stop and $20 hard cap are retained. Offline verification incurred $0.00 in provider spend.

## Release

Apply and verify the journal for `20261202202017_bind_hourly_youtube_discovery_targets.sql` before the checked deployment. It adds a nullable field and a service-only reservation wrapper. Existing provider job records remain readable. After the new release is active, bind the recurring pilot to its serving epoch and verify the next native slot's RSS identities, Apify charges and timed archive rows. Before a code rollback, reconcile bound jobs under this release so their imports use the stored targets.

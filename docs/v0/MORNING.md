# Your checklist

Short list of things only you can do. The older checklist is in [docs/archive](../archive/MORNING-2026-10-21-to-2026-12-04.md).

## Open (all optional)

1. **Delete two OpenRouter keys that nothing uses any more.** At openrouter.ai → Settings → Keys:
   - `recap-pipeline-v2`: the new services now use `therecap-prod`, which has a $5 monthly limit.
   - The old pipeline's key: it was removed from the website on 8 December.

   Leaving them is low risk, but deleting them means neither can be spent.
2. **Old review records in the database (no action recommended yet).** The database holds 323 MB of the free plan's 500 MB. Most of it is the old pipeline's review records. The new pipeline adds little, so there is no need to delete them now. If space gets tight, reply "delete old reviews". The old cards and recap history readers can see would stay.
3. **Rotate two old local secrets (low priority).** During the 5 December session, two values stored in `.local/` on your computer were displayed in the assistant's session output: the old worker shared secret and the Resend webhook secret. They were not sent anywhere else.

## Done

- Approved decisions 1 to 5 on 5 December.
- Provided the Apify token and OpenRouter key for the new services. The Apify account has a $5 monthly limit.
- 8 December: the monthly cap and budget questions are settled.
  - The new services use their own OpenRouter key, `therecap-prod`, which has a $5 monthly limit.
  - Their budgets total $5.90 a month.
  - The old pipeline is off, so total spending stays well inside your $20.
  - No reply needed.

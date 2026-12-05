# Your checklist

Short list of things only you can do. The older checklist is in [docs/archive](../archive/MORNING-2026-10-21-to-2026-12-04.md).

## Open

1. **Set the OpenRouter key to $2 a month.** At openrouter.ai → Settings → Keys, edit the `recap-pipeline-v2` key: credit limit **$2**, reset **monthly**. It is currently a one-time $50 limit. The pipeline's own AI budgets stop at $1.70 a month either way; this makes the provider enforce the cap you approved.
2. **Decide the December budget for the new pipeline.** It costs about $0.035 per video, and $0.88 went on today's tests, so the $2 monthly budget covers roughly 30 more videos this month. Recommendation: raise it to **$4 for December** if the current pipeline's actual December spend stays below $16, so the total stays under $20. Otherwise later videos wait for January. Tell the assistant which you prefer.
3. **Optional: cap the old pipeline's OpenRouter key too.** If you want the provider to enforce the current pipeline's $18 operating stop as well, set that key's limit to $18 a month.
4. **Optional: rotate two old local secrets.** During the 5 December session, two values stored in `.local/` on your computer (the old worker shared secret and the Resend webhook secret) were displayed in the assistant's session output. They were not sent anywhere else. Rotating them is low priority.

## Done

- Approved decisions 1 to 5 on 5 December.
- Provided the Apify token and OpenRouter key for the new services. The Apify account already has a $5 monthly limit.

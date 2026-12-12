# Pipeline v2

Independent services that collect YouTube videos and turn them into checked takeaways and keywords. Design and rules: [docs/pipeline/DESIGN.md](../docs/pipeline/DESIGN.md).

| Service | Worker | Runs | Does |
|---|---|---|---|
| Discovery | `recap-pipeline-discovery` | every 15 min | reads each channel's public feed (or its public videos page when the feed fails), records new videos and the last day of checks per channel |
| Transcripts | `recap-pipeline-transcripts` | queue, Apify webhook, every 5 min | one Apify run per batch, stores numbered transcript segments |
| Takeaways | `recap-pipeline-takeaways` | queue, every 10 min | up to five cited takeaways per video |
| Keywords | `recap-pipeline-keywords` | queue, every 10 min | up to 15 verbatim keywords per video |
| Checker | `recap-pipeline-checker` | queue, every 10 min | rules, then one independent AI check per video and kind |
| Daily recap | `recap-pipeline-recap` | every 5 min | each reader's daily recap at their chosen local time, from published items |

## Work on it

```sh
cd pipeline
npm ci
npm run check            # typecheck and offline tests
npm run rehearse:db      # migrations and SQL checks on a throwaway local PostgreSQL 17
```

## Deploy one service

```sh
npx wrangler deploy -c services/<name>/wrangler.jsonc
```

Nothing else pauses. Secrets are set once per Worker with `npx wrangler secret put <NAME> -c services/<name>/wrangler.jsonc`: `SUPABASE_SECRET_KEY` (the `recap_pipeline_v2` key) for all, `APIFY_TOKEN` for transcripts, `OPENROUTER_API_KEY` for takeaways, keywords and checker. The recap service needs only `SUPABASE_SECRET_KEY`.

The Takeaways worker also runs guide checks on ready transcripts and post evidence. The `guides` row in `pipeline_services` controls those jobs and their monthly budget. Its sweep picks up existing imports. A separate model compares every section against the ordered steps and checks one revision if the draft missed details present in the source. The reader sees the guide only when every section passes, or a link to the original when a gap remains.

## Database changes

Add `db/migrations/NNNN_name.sql` ending in a bare `commit;`, add checks to `db/tests/`, run `npm run rehearse:db`, then `SUPABASE_ACCESS_TOKEN=… db/apply.sh` (each migration is applied once and journaled in `pipeline_schema_migrations`).

## Operate (SQL, service role)

```sql
-- Switch a service on or off. Only that service is affected.
update pipeline_services set enabled = true where name = 'takeaways';
-- Change a monthly budget (USD) or a setting.
update pipeline_services set monthly_budget_usd = 2 where name = 'takeaways';
update pipeline_services set settings = settings || '{"model": "openai/gpt-6.2-sol"}' where name = 'takeaways';
-- Try a new prompt or model side by side: give it a new version; readers keep seeing activeVersion.
update pipeline_services set settings = settings || '{"version": "tk2"}' where name = 'takeaways';
-- Make it live for new videos only: older videos keep the first fallback version they have.
update pipeline_services set settings = settings || '{"activeVersion": "tk3", "fallbackVersions": ["tk2"]}' where name = 'takeaways';
-- Add a channel.
insert into pipeline_channels (channel_id) values ('UC…');
-- Or let readers' follows decide: Discovery adds followed YouTube channels and pauses unfollowed ones (cap: maxChannels).
update pipeline_services set settings = settings || '{"followReaders": true, "maxChannels": 60}' where name = 'discovery';
-- This month's spend per service.
select service, sum(usd) from pipeline_spend where created_at >= date_trunc('month', now()) group by service;
```

### Instagram and LinkedIn posts

Discovery reads public Instagram videos, photos, carousels and captions, and LinkedIn post text through Apify. Transcripts prepares numbered evidence from Instagram speech, visible text and visual observations, using the existing capped OpenRouter key through the Takeaways worker’s internal media entrypoint. Deploy Takeaways before first deploying that binding in Transcripts. The same Takeaways, Keywords and Checker services use the extracted evidence. Instagram citations link to the original post, and missing media stays unavailable. A post can have up to 20 attachments. Inline media batches accept up to 14 MiB. Larger MP4s with a reported duration of up to ten minutes are processed in sequential clips, with audio and timestamps preserved.

Set `pipeline_services.discovery.settings.socialEnabled` to run a daily check per platform, within Discovery's monthly budget. `socialMaxChannels` controls the number checked per platform each day (default 2, maximum 10). The least recently checked profiles go first. `socialChannels` can include explicit public profile IDs, such as `instagram:example`, `linkedin:in:example` or `linkedin:company:example`. Set `socialFollowReaders` to `false` for a configured pilot only. Each check requests up to three posts per profile over a rolling 48-hour window, with seven days on the first check. An empty response stays partial, because the provider may have hit a visibility limit.

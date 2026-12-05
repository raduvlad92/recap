# Demo and evidence log

Short entries only for demonstrations to the founder and for operations that spend money or delete or overwrite production data. The log up to 4 December is in [docs/archive](archive/DEMO-LOG-2026-10-15-to-2026-12-04.md).

## 5 December 2026 · Pipeline v2 goes live beside the current pipeline

- Database: migration `0001_pipeline_foundation` rehearsed on a throwaway PostgreSQL 17.11 and applied once through the Supabase Management API. Additive only: new `pipeline_*` tables, views and functions; no existing object changed. Verified afterwards: six services seeded off, three pilot channels, row-level security on every table, no access for the public API roles.
- Credentials: a dedicated Supabase secret key `recap_pipeline_v2` was created for the new services. Apify token and OpenRouter key supplied by the founder; all stored only as Cloudflare Worker secrets.
- Cloudflare: five queues and five Workers (`recap-pipeline-discovery`, `-transcripts`, `-takeaways`, `-keywords`, `-checker`) deployed from this branch. Discovery and Transcripts switched on; the three analysis services deployed switched off.

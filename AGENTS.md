# Working on therecap

Start each session with STATUS.md and PLAN.md (one page each) and the newest entries in docs/DECISIONS.md. Read docs/pipeline/DESIGN.md before touching collection or analysis. GLOSSARY.md holds domain language; docs/RESEARCH.md and docs/VALIDATION.md hold research and source tests. Older running logs are in docs/archive/.

The founder is not a developer. Explain conclusions in plain language, research factual questions independently, and recommend an answer when a business decision is needed. Keep interview rounds short and respect settled answers.

## Founder product decisions

- Aim for rapid growth. Explore consultants, marketing/brand-monitoring buyers and general readers; choose a focus from evidence.
- Public creators do not have to join or authorize the app. Usable underlying content comes first; comments and audience statistics can follow later.
- Collect through vendor APIs and scrapers (Apify first, Bright Data and alternatives evaluated by cost); the YouTube public feed may be read for discovery. A missing official API is not, by itself, a failed access test.
- The first release is a website that works well on phones and computers. Start with editable source collections and pasted creator links; automatic following-list import can come later.
- History is in date order, with topics inside each day prioritized by explicitly chosen interests and an all-updates option.
- The main recap is about five minutes: up to five main topics, expandable details, updated-source counts, snippets and original links; quiet days stay short. One daily recap at the reader's chosen local time, with an optional email reminder linking to the website.
- First-release analysis covers topics, brand mentions and explicitly disclosed sponsors. Source sentiment, comment sentiment and audience statistics come later.
- Launch with multiple interface and recap languages (the exact list is proposed until approved).
- Keep dated recap history until deletion, with original-update citations, creator-linked references, export/delete controls, visible corrections and unavailable-original notices.
- Use clear limits with larger allowances than the former 15-source/500-update/60-minute recommendation (exact numbers proposed until approved).

## How we build (decided 5 December 2026)

- Collection and analysis are being rebuilt as independent services in `pipeline/`: Discovery, Transcripts, Takeaways, Keywords and Checker, then Daily recap. Each has its own queue, schedule, on/off switch, monthly budget and deployment, writes only its own tables, and processes each video once for all readers. Follow docs/pipeline/DESIGN.md.
- Do not add features to the old pipeline (the collection and analysis code in netlify/functions/_shared, cloudflare/jobs.ts and their SQL functions). Change it only for security, data loss, or to keep the current pilot working until the switch.
- Ship small changes often. A pipeline service deploys on its own without pausing anything else; there is no global pause, epoch fence or 72-hour observation for pipeline releases. The old release controller still governs the old Workers until they are retired.
- Spending: hard limits at the providers (OpenRouter key, Apify account) plus each service's monthly budget in `pipeline_services`. Total monthly spending stays at $20 until the founder changes it. Record actual charges and mark estimates as estimates. No per-call holds or reservations in new code, and no new supplier subscriptions without the founder.
- Pipeline database changes go in pipeline/db/migrations, are rehearsed with pipeline/db/rehearse.sh and applied with pipeline/db/apply.sh. Business rules live in TypeScript; SQL holds tables, constraints and small atomic claims.
- `npm run check` in pipeline/ must pass. Before changing a model or prompt that readers see, compare versions on the labelled test set.

## Records (keep them short)

- STATUS.md and PLAN.md stay one page each. Edit them in place; replace outdated text instead of appending.
- Add a dated entry to docs/DECISIONS.md only for founder decisions.
- Write evidence only for operations that spend money or delete or overwrite production data: what ran, what it cost, what changed. Put it in the pull request or a short file under docs/evidence/.
- Owner actions go in docs/v0/MORNING.md as a short checklist. Do not ask the founder again for permissions already given.
- Add ADRs only for consequential decisions with a real trade-off. Keep GLOSSARY.md free of implementation details.

## Honesty

- Distinguish what a supplier documents from what has actually been run and verified. Do not call platform titles or descriptions full-content coverage.
- Never present a mockup, fixture, local check, deployment or live collection as another kind of proof. Report failures and skipped steps plainly.

## Privacy and security

- Never put credentials, scraped personal datasets or participant identities in Git. Secrets live in Cloudflare Worker secrets; the pipeline services use their own Supabase secret key (`recap_pipeline_v2`) so they can be cut off without touching the site.
- Keep emails, saved reader follows, private account identifiers and credentials out of public pages and screenshots. Public catalogue, API and page reads never include private administrative records. Pipeline tables are service-role only.
- Admin access is enforced on the server with a private allowlist and a verified primary identity; never grant it through a browser flag, user-editable metadata or the first signup. The owner is already configured.

## Catalogue

The recap Supabase project (zlfdqzabsfndifxiqguo) holds 560 creator records and 600 channels (120 each on YouTube, Instagram, X, Substack and LinkedIn). Preserve research evidence and original channel URLs. Merge identities only through inspected official-domain or profile cross-links with compatible names and kinds; never invent members or credits; the unresolved Ottolenghi Instagram/Substack pair stays separate (docs/catalogue/IMPORT-REPORT.md). Do not rerun an old seed over live admin edits. scripts/build-catalogue.mjs reproduces the reviewed seed offline.

## Scope

Authorized: the working v0 website and its review deployment (recap.filternode.dev), the admin panel and public creator pages, and building and running the new pipeline services within the budgets above. Not authorized without the founder: customer outreach, a paid launch or payments, new supplier subscriptions, and uncapped metered automation. Clerk remains a development instance.

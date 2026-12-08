import { TERMINAL_RUN_STATUSES, type ApifyRun } from '../../../shared/apify';
import { eq, inList, type Db } from '../../../shared/db';
import { errorMessage, log } from '../../../shared/log';
import { checkBudget, numberSetting, recordSpend, type ServiceRow } from '../../../shared/service';
import { SOCIAL_PLATFORMS, socialChannel, socialPost, sourceChannel, type SocialPlatform } from '../../../shared/source-ids';
import type { PipelineMessage } from '../../../shared/types';
import type { DiscoveryStore, VideoRow } from './discovery';

const POSTS_PER_SOURCE = 3;
const DAY_MS = 86_400_000;
const USAGE_SETTLE_MS = 10 * 60_000;

export interface SocialApifyBinding {
  startSocial(platform: SocialPlatform, input: Record<string, unknown>, maxItems: number, maxChargeUsd: number): Promise<ApifyRun>;
  socialRun(runId: string): Promise<ApifyRun>;
  socialItems(datasetId: string, limit: number): Promise<unknown[]>;
}

interface SocialRun {
  platform: SocialPlatform; check_date: string; channel_ids: string[]; since_at: string; started_at: string;
  max_charge_usd: number; run_id: string | null;
}
interface SocialVideo extends VideoRow { post_text: string }
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
const string = (value: unknown): string => typeof value === 'string' ? value : '';

function channelUrl(id: string): string {
  const [platform, kind, slug] = id.split(':');
  return platform === 'instagram' ? `https://www.instagram.com/${kind}/` : `https://www.linkedin.com/${kind}/${slug}/`;
}

export function socialInput(run: Pick<SocialRun, 'platform' | 'channel_ids' | 'since_at'>) {
  const urls = run.channel_ids.map(channelUrl);
  const since = new Date(run.since_at).toISOString();
  return run.platform === 'instagram'
    ? { username: urls, resultsLimit: POSTS_PER_SOURCE, skipPinnedPosts: true, onlyPostsNewerThan: since.slice(0, 10) }
    : { targetUrls: urls, maxPosts: POSTS_PER_SOURCE, postedLimitDate: since, includeQuotePosts: false, includeReposts: false, scrapeReactions: false, scrapeComments: false };
}

export function socialRows(run: Pick<SocialRun, 'platform' | 'channel_ids' | 'since_at'>, items: unknown[], now: Date): SocialVideo[] {
  const wanted = new Set(run.channel_ids), found = new Map<string, SocialVideo>(), counts = new Map<string, number>();
  for (const value of items) {
    const item = object(value), author = object(item.author);
    if (item.error || item.demo === true || item.type === 'comment' || item.type === 'reaction' || item.repostedBy || item.repostedPost) continue;
    const platform = run.platform;
    const owner = string(item.ownerUsername || object(item.owner).username);
    const ownerUrl = platform === 'instagram' && /^[a-z0-9._]{1,30}$/i.test(owner)
      ? `https://www.instagram.com/${owner}/` : platform === 'linkedin' ? author.linkedinUrl || author.url : null;
    const channel = socialChannel(platform, ownerUrl);
    if (!channel || !wanted.has(channel.id) || (counts.get(channel.id) ?? 0) >= POSTS_PER_SOURCE) continue;
    const post = socialPost(platform, item.url || item.linkedinUrl);
    if (!post || found.has(post.id)) continue;
    if (platform === 'instagram' && item.shortCode && post.id !== `instagram:${item.shortCode}`) continue;
    const date = item.timestamp || object(item.postedAt).date || item.createdAt;
    const at = typeof date === 'number' ? date : Date.parse(string(date));
    if (!Number.isFinite(at) || at < Date.parse(run.since_at) || at > now.getTime()) continue;
    const body = string(platform === 'instagram' ? item.caption : item.content || item.text).replace(/\0/g, '').trim();
    if (!body || body.length > 5000) continue;
    const title = Array.from(body.replace(/\s+/g, ' ')).slice(0, 110).join('');
    found.set(post.id, { video_id: post.id, channel_id: channel.id, title, url: post.url, published_at: new Date(at).toISOString(), is_short: false, post_text: body });
    counts.set(channel.id, (counts.get(channel.id) ?? 0) + 1);
  }
  return [...found.values()];
}

export function wantedSocialChannels(readers: Awaited<ReturnType<DiscoveryStore['readerFollows']>>, service: ServiceRow): string[] {
  const wanted = new Set<string>();
  for (const value of Array.isArray(service.settings.socialChannels) ? service.settings.socialChannels : []) {
    if (typeof value !== 'string') continue;
    const platform = SOCIAL_PLATFORMS.find(kind => value.startsWith(`${kind}:`));
    if (platform && socialChannel(platform, channelUrl(value))?.id === value) wanted.add(value);
  }
  if (service.settings.socialFollowReaders === false) return [...wanted].sort();
  for (const reader of readers) {
    const followed = new Set(Array.isArray(reader.followed) ? reader.followed : []);
    for (const value of Array.isArray(reader.sources) ? reader.sources : []) {
      const source = object(value);
      if (!followed.has(source.id) || (source.platform !== 'Instagram' && source.platform !== 'LinkedIn')) continue;
      const id = sourceChannel(source);
      if (id) wanted.add(id);
    }
  }
  return [...wanted].sort();
}

const dayFilter = (run: SocialRun) => `${eq('platform', run.platform)}&${eq('check_date', run.check_date)}`;

/** Pay-per-event usage can increase after Apify reports a terminal status. */
export function settledUsage(run: ApifyRun | null, now: Date): number | null {
  const finished = Date.parse(run?.finishedAt ?? '');
  return run && TERMINAL_RUN_STATUSES.has(run.status) && finished <= now.getTime() - USAGE_SETTLE_MS ? run.usageTotalUsd : null;
}

async function reconcileSocialSpend(db: Db, apify: SocialApifyBinding, now: Date): Promise<void> {
  const after = encodeURIComponent(new Date(now.getTime() - 2 * DAY_MS).toISOString());
  const before = encodeURIComponent(new Date(now.getTime() - USAGE_SETTLE_MS).toISOString());
  const entries = await db.select<{ ref: string }>('pipeline_spend',
    `select=ref&service=eq.discovery&provider=eq.apify&estimated=eq.true&created_at=gte.${after}&created_at=lte.${before}&ref=not.like.social:*&limit=8`);
  for (const { ref } of entries) {
    try {
      const usd = settledUsage(await apify.socialRun(ref), now);
      if (usd !== null) await recordSpend(db, { service: 'discovery', provider: 'apify', ref, usd }, { replace: true });
    } catch (error) {
      log('discovery', 'social_spend_reconcile_failed', { runId: ref, error: errorMessage(error) });
    }
  }
}

async function finishRun(db: Db, run: SocialRun, apify: SocialApifyBinding, now: Date, send: (messages: PipelineMessage[]) => Promise<void>): Promise<void> {
  const provider = run.run_id ? await apify.socialRun(run.run_id) : null;
  if (provider ? !TERMINAL_RUN_STATUSES.has(provider.status) : now.getTime() - Date.parse(run.started_at) < 20 * 60_000) return;
  const settled = settledUsage(provider, now);
  const charge = settled ?? Number(run.max_charge_usd);
  await recordSpend(db, { service: 'discovery', provider: 'apify', ref: run.run_id ?? `social:${run.platform}:${run.check_date}`, usd: charge, estimated: settled === null });

  const successful = provider?.status === 'SUCCEEDED' && !!provider.defaultDatasetId;
  const items = successful ? await apify.socialItems(provider.defaultDatasetId!, run.channel_ids.length * POSTS_PER_SOURCE + run.channel_ids.length) : [];
  const posts = socialRows(run, items, now);
  const fresh = await db.insert<{ video_id: string }>('pipeline_videos', posts, { onConflict: 'video_id', ignoreDuplicates: true });
  if (fresh.length) await send(fresh.map(row => ({ v: 1, type: 'video.found', videoId: row.video_id })));
  const seen = new Set(posts.map(row => row.channel_id));
  for (const channelId of run.channel_ids) {
    const hasText = seen.has(channelId);
    await db.update('pipeline_channels', eq('channel_id', channelId), {
      last_checked_at: now.toISOString(), last_check_status: hasText ? 'ok' : successful ? 'partial' : 'error',
      last_check_error: hasText ? null : successful ? 'No attributable post text returned in the bounded check' : `Apify status: ${provider?.status ?? 'unknown'}`,
    });
  }
  await db.update('pipeline_social_runs', dayFilter(run), { processed_at: now.toISOString() });
  log('discovery', 'social_run_finished', { platform: run.platform, runId: run.run_id, posts: posts.length, inserted: fresh.length, chargeUsd: charge, estimated: settled === null });
}

export async function collectSocial(db: Db, store: DiscoveryStore, apify: SocialApifyBinding, now: Date, send: (messages: PipelineMessage[]) => Promise<void>) {
  const service = await store.service();
  if (!service.enabled) return;
  await reconcileSocialSpend(db, apify, now).catch(error => log('discovery', 'social_spend_read_failed', { error: errorMessage(error) }));
  const active = (await db.select<SocialRun>('pipeline_social_runs', 'processed_at=is.null&limit=1'))[0];
  if (active) return finishRun(db, active, apify, now, send);
  if (service.settings.socialEnabled !== true) return;

  const wanted = wantedSocialChannels(await store.readerFollows(), service);
  const channels = await db.select<{ channel_id: string; enabled: boolean; last_checked_at: string | null }>('pipeline_channels', 'select=channel_id,enabled,last_checked_at&platform=in.(instagram,linkedin)');
  const wantedIds = new Set(wanted);
  const pause = channels.filter(c => c.enabled).map(c => c.channel_id).filter(id => !wantedIds.has(id));
  if (pause.length) await db.update('pipeline_channels', inList('channel_id', pause), { enabled: false });
  const checkDate = now.toISOString().slice(0, 10);
  const done = await db.select<{ platform: SocialPlatform }>('pipeline_social_runs', `${eq('check_date', checkDate)}&select=platform`);
  const platform = SOCIAL_PLATFORMS.find(kind => !done.some(run => run.platform === kind) && wanted.some(id => id.startsWith(`${kind}:`)));
  if (!platform) return;
  const last = new Map(channels.map(channel => [channel.channel_id, channel.last_checked_at ?? '']));
  const maxChannels = Math.floor(numberSetting(service, 'socialMaxChannels', 2, 1, 10));
  const selected = wanted.filter(id => id.startsWith(`${platform}:`))
    .sort((a, b) => (last.get(a) ?? '').localeCompare(last.get(b) ?? '')).slice(0, maxChannels);
  const maxCharge = (2 + selected.length * 7) / 1000;
  if (!(await checkBudget(db, service, maxCharge)).allowed) return;
  await db.insert('pipeline_channels', selected.map(channel_id => ({ channel_id, platform, enabled: true })), { onConflict: 'channel_id', ignoreDuplicates: true });
  await db.update('pipeline_channels', inList('channel_id', selected), { enabled: true });
  const lookbackDays = selected.some(id => !last.get(id)) ? 7 : 2;
  const claimed = await db.insert<SocialRun>('pipeline_social_runs', [{
    platform, check_date: checkDate, channel_ids: selected, since_at: new Date(now.getTime() - lookbackDays * DAY_MS).toISOString(),
    started_at: now.toISOString(), max_charge_usd: maxCharge,
  }], { ignoreDuplicates: true });
  const run = claimed[0];
  if (!run) return;
  try {
    const started = await apify.startSocial(platform, socialInput(run), selected.length * POSTS_PER_SOURCE, maxCharge);
    await db.update('pipeline_social_runs', dayFilter(run), { run_id: started.id });
  } catch (error) {
    // The start may have succeeded before the connection failed. Do not start it again.
    log('discovery', 'social_start_failed', { platform, error: errorMessage(error) });
  }
}

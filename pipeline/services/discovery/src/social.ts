import { TERMINAL_RUN_STATUSES, type ApifyRun } from '../../../shared/apify';
import { instagramMediaUrl, MAX_INSTAGRAM_ASSETS, type InstagramAsset, type InstagramMedia } from '../../../shared/instagram-media';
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
interface SocialVideo extends VideoRow { post_text: string; instagram_media?: InstagramMedia }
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

function instagramAsset(item: Record<string, unknown>, video = false): InstagramAsset | undefined {
  const previewUrl = instagramMediaUrl(item.displayUrl);
  if (!video && item.type !== 'Video' && !item.videoUrl) {
    const url = previewUrl ?? instagramMediaUrl(Array.isArray(item.images) ? item.images[0] : undefined);
    return url ? { type: 'image', url } : undefined;
  }
  const url = instagramMediaUrl(item.videoUrl);
  const duration = item.videoDuration;
  return url ? { type: 'video', url, ...(previewUrl ? { previewUrl } : {}),
    ...(typeof duration === 'number' && duration > 0 && Number.isFinite(duration) ? { durationSeconds: duration } : {}) } : undefined;
}

export function instagramMedia(item: Record<string, unknown>, postUrl: string): InstagramMedia {
  const children: unknown[] = Array.isArray(item.childPosts) ? item.childPosts : [];
  if (item.type === 'Sidecar' || children.length || (Array.isArray(item.images) && item.images.length > 1)) {
    // Child rows preserve carousel order and identify videos. The images list also
    // contains video thumbnails, so use it only if the actor supplied no children.
    const images: unknown[] = Array.isArray(item.images) ? item.images : [];
    const slots = children.length ? children : images.map(displayUrl => ({ displayUrl }));
    const expected = Math.max(slots.length, images.length);
    const assets = slots.slice(0, MAX_INSTAGRAM_ASSETS).flatMap(value => instagramAsset(object(value)) ?? []);
    return { kind: 'carousel', assets, complete: children.length > 1 && assets.length === expected };
  }
  const video = item.type === 'Video' || !!item.videoUrl || /instagram\.com\/(reel|tv)\//.test(postUrl);
  const asset = instagramAsset(item, video);
  return { kind: video ? 'video' : item.type === 'Image' || asset ? 'image' : 'unknown', assets: asset ? [asset] : [], complete: !!asset };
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
    if (!channel || !wanted.has(channel.id)) continue;
    const post = socialPost(platform, item.url || item.linkedinUrl);
    if (!post) continue;
    const previous = found.get(post.id);
    if (!previous && (counts.get(channel.id) ?? 0) >= POSTS_PER_SOURCE) continue;
    if (previous && (platform !== 'instagram' || previous.instagram_media?.complete || previous.channel_id !== channel.id)) continue;
    if (platform === 'instagram' && item.shortCode && post.id !== `instagram:${item.shortCode}`) continue;
    const date = item.timestamp || object(item.postedAt).date || item.createdAt;
    const at = typeof date === 'number' ? date : Date.parse(string(date));
    if (!Number.isFinite(at) || at < Date.parse(run.since_at) || at > now.getTime()) continue;
    const body = string(platform === 'instagram' ? item.caption : item.content || item.text).replace(/\0/g, '').trim();
    const media = platform === 'instagram' ? instagramMedia(item, post.url) : undefined;
    if ((!body && (!media || media.kind === 'unknown')) || body.length > 5000) continue;
    if (previous && !media?.complete && (previous.post_text || !body)) continue;
    const title = Array.from(body.replace(/\s+/g, ' ')).slice(0, 110).join('') ||
      (media?.kind === 'video' ? 'Instagram video' : media?.kind === 'carousel' ? 'Instagram carousel' : 'Instagram photo');
    const row = { video_id: post.id, channel_id: channel.id, title, url: post.url, published_at: new Date(at).toISOString(), is_short: false, post_text: body };
    found.set(post.id, { ...row, ...(media ? { instagram_media: media } : {}) });
    if (!previous) counts.set(channel.id, (counts.get(channel.id) ?? 0) + 1);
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

async function savePosts(db: Db, posts: SocialVideo[], replay = false): Promise<string[]> {
  const fresh = await db.insert<{ video_id: string }>('pipeline_videos', posts, { onConflict: 'video_id', ignoreDuplicates: true });
  const queued = new Set(fresh.map(row => row.video_id));
  const existing = posts.filter(row => row.instagram_media && !queued.has(row.video_id));
  if (!existing.length) return [...queued];
  const transcripts = await db.select<{ video_id: string; instagram_evidence: boolean }>('pipeline_transcripts',
    `select=video_id,instagram_evidence&${inList('video_id', existing.map(row => row.video_id))}`);
  const analyzed = new Set(transcripts.filter(row => row.instagram_evidence).map(row => row.video_id));
  for (const row of existing) {
    if (replay && analyzed.has(row.video_id)) continue;
    const filter = `${eq('video_id', row.video_id)}&${eq('channel_id', row.channel_id)}`;
    // A partial response must not erase a usable set of media URLs.
    const coverage = row.instagram_media?.complete ? '' : '&or=(instagram_media.is.null,instagram_media->>complete.eq.false)';
    await db.update('pipeline_videos', filter + coverage, { instagram_media: row.instagram_media });
    if (!analyzed.has(row.video_id)) queued.add(row.video_id);
  }
  return [...queued];
}

/** Replay retained runs during rollout to recover media for already-collected posts. */
async function replayInstagram(db: Db, apify: SocialApifyBinding, now: Date, send: (messages: PipelineMessage[]) => Promise<void>) {
  const after = encodeURIComponent(new Date(now.getTime() - 7 * DAY_MS).toISOString());
  const [run] = await db.select<SocialRun>('pipeline_social_runs',
    `platform=eq.instagram&run_id=not.is.null&processed_at=gte.${after}&media_replayed_at=is.null&order=processed_at.desc&limit=1`);
  if (!run?.run_id) return;
  const provider = await apify.socialRun(run.run_id);
  if (provider.status === 'SUCCEEDED' && provider.defaultDatasetId) {
    const dataset = await apify.socialItems(provider.defaultDatasetId, run.channel_ids.length * (POSTS_PER_SOURCE + 1));
    const ids = await savePosts(db, socialRows(run, dataset, now), true);
    if (ids.length) await send(ids.map(videoId => ({ v: 1, type: 'video.found', videoId })));
  }
  await db.update('pipeline_social_runs', dayFilter(run), { media_replayed_at: now.toISOString() });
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
  const fresh = await savePosts(db, posts);
  if (fresh.length) await send(fresh.map(videoId => ({ v: 1, type: 'video.found', videoId })));
  const seen = new Set(posts.map(row => row.channel_id));
  for (const channelId of run.channel_ids) {
    const foundPost = seen.has(channelId);
    await db.update('pipeline_channels', eq('channel_id', channelId), {
      last_checked_at: now.toISOString(), last_check_status: foundPost ? 'ok' : successful ? 'partial' : 'error',
      last_check_error: foundPost ? null : successful ? 'No attributable post returned in the bounded check' : `Apify status: ${provider?.status ?? 'unknown'}`,
    });
  }
  // `posts` lets health see runs where every channel came back empty (instagram_stale).
  await db.update('pipeline_social_runs', dayFilter(run), {
    processed_at: now.toISOString(), posts: posts.length, ...(run.platform === 'instagram' ? { media_replayed_at: now.toISOString() } : {}),
  });
  log('discovery', 'social_run_finished', { platform: run.platform, runId: run.run_id, posts: posts.length, inserted: fresh.length, chargeUsd: charge, estimated: settled === null });
}

export async function collectSocial(db: Db, store: DiscoveryStore, apify: SocialApifyBinding, now: Date, send: (messages: PipelineMessage[]) => Promise<void>) {
  const service = await store.service();
  if (!service.enabled) return;
  await reconcileSocialSpend(db, apify, now).catch(error => log('discovery', 'social_spend_read_failed', { error: errorMessage(error) }));
  const active = (await db.select<SocialRun>('pipeline_social_runs', 'processed_at=is.null&limit=1'))[0];
  if (active) return finishRun(db, active, apify, now, send);
  if (service.settings.socialEnabled !== true) return;
  await replayInstagram(db, apify, now, send).catch(error => log('discovery', 'instagram_media_replay_failed', { error: errorMessage(error) }));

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

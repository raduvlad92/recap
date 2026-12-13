import type { Fetcher } from '../../../shared/db';
import { errorMessage, log, mapLimit } from '../../../shared/log';
import { numberSetting, type ServiceRow } from '../../../shared/service';
import { youtubeSourceChannel } from '../../../shared/source-ids';
import type { PipelineMessage } from '../../../shared/types';
import { parseYouTubeFeed, sameChannel, type FeedEntry } from './feed';
import { PAGE_HEADERS, pageUrl, parseChannelPage } from './page';

/** One discovery check, newest first in `check_history`. `fallback`: the feed failed and the videos page was read. */
export interface CheckEntry { at: string; status: 'ok' | 'fallback' | 'error'; error?: string }
/** One day of checks at the 15-minute schedule. */
export const CHECK_HISTORY_MAX = 96;

export interface Channel { channel_id: string; title: string | null; added_at: string; check_history?: CheckEntry[] | null }
export interface VideoRow {
  video_id: string; channel_id: string; title: string; url: string; published_at: string; is_short: boolean | null;
}
export interface ChannelCheck {
  title?: string; last_checked_at: string; last_check_status: 'ok' | 'error'; last_check_error: string | null; check_history: CheckEntry[];
}

/** Everything discovery needs from the database. */
export interface DiscoveryStore {
  service(): Promise<ServiceRow>;
  channels(): Promise<Channel[]>;
  /** Inserts new videos and returns only the IDs that did not exist before. */
  insertVideos(rows: VideoRow[]): Promise<string[]>;
  recordCheck(channelId: string, check: ChannelCheck): Promise<void>;
  /** Reader follows as saved: each reader's sources and followed source IDs. */
  readerFollows(): Promise<Array<{ sources: unknown; followed: unknown }>>;
  /** Every pipeline channel with its switch. */
  allChannels(): Promise<Array<{ channel_id: string; enabled: boolean }>>;
  addChannels(channelIds: string[]): Promise<void>;
  setEnabled(channelIds: string[], enabled: boolean): Promise<void>;
}

/** YouTube channels that at least one reader follows, most-followed first. */
export function followedChannelIds(readers: Array<{ sources: unknown; followed: unknown }>): string[] {
  const counts = new Map<string, number>();
  for (const reader of readers) {
    const followed = new Set(Array.isArray(reader.followed) ? reader.followed : []);
    const mine = new Set<string>();
    for (const source of Array.isArray(reader.sources) ? reader.sources : []) {
      if (!source || typeof source !== 'object' || !followed.has(source.id) || source.platform !== 'YouTube') continue;
      // A pasted handle link (/@name) carries the channel ID the website resolved for it.
      const id = youtubeSourceChannel(source);
      if (id) mine.add(id);
    }
    for (const id of mine) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([id]) => id);
}

/** With `followReaders` on, the channels readers follow are collected and the
 * rest are paused (never deleted). `maxChannels` caps how many run at once. */
export async function syncFollowedChannels(store: DiscoveryStore, service: ServiceRow): Promise<{ added: number; enabled: number; paused: number } | null> {
  if (service.settings.followReaders !== true) return null;
  const max = numberSetting(service, 'maxChannels', 60, 1, 500);
  const wanted = followedChannelIds(await store.readerFollows()).slice(0, max);
  const existing = await store.allChannels();
  const known = new Map(existing.map(c => [c.channel_id, c.enabled]));
  const add = wanted.filter(id => !known.has(id));
  const enable = wanted.filter(id => known.get(id) === false);
  const keep = new Set(wanted);
  const pause = existing.filter(c => c.enabled && !keep.has(c.channel_id)).map(c => c.channel_id);
  if (add.length) await store.addChannels(add);
  if (enable.length) await store.setEnabled(enable, true);
  if (pause.length) await store.setEnabled(pause, false);
  return { added: add.length, enabled: enable.length, paused: pause.length };
}

export interface DiscoveryDeps {
  store: DiscoveryStore;
  fetcher: Fetcher;
  send: (messages: PipelineMessage[]) => Promise<void>;
  now: () => Date;
  pause?: (ms: number) => Promise<void>;
}

export interface ChannelResult { channelId: string; status: 'ok' | 'fallback' | 'error'; entries: number; newVideos: number; error?: string }
export interface DiscoveryResult { skipped?: 'disabled'; channels: ChannelResult[] }

export const feedUrl = (channelId: string) => 'https://www.youtube.com/feeds/videos.xml?channel_id=' + channelId;

/** YouTube's public feed intermittently returns 404 or 5xx; try twice. */
async function downloadFeed(channelId: string, deps: DiscoveryDeps): Promise<string> {
  let last = '';
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      // Call as a plain function: Workers reject fetch invoked with another `this`.
      const fetcher = deps.fetcher;
      const response = await fetcher(feedUrl(channelId), {
        headers: { accept: 'application/atom+xml, application/xml;q=0.9' }, redirect: 'follow', signal: AbortSignal.timeout(15_000),
      });
      if (response.ok) return await response.text();
      last = `HTTP ${response.status}`;
      await response.body?.cancel();
    } catch (error) {
      last = errorMessage(error);
    }
    if (attempt === 1) await (deps.pause ?? (ms => new Promise(r => setTimeout(r, ms))))(1_500);
  }
  throw new Error(`Feed unavailable: ${last}`);
}

/** The channel's public videos page, parsed. A redirect means a consent or sign-in page, so it counts as a
 * failure. YouTube now and then serves a page without its video data, so a failed page is tried once more. */
async function readPage(channelId: string, deps: DiscoveryDeps): Promise<ReturnType<typeof parseChannelPage>> {
  let last: unknown;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const fetcher = deps.fetcher;
      const response = await fetcher(pageUrl(channelId), { headers: PAGE_HEADERS, redirect: 'manual', signal: AbortSignal.timeout(20_000) });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`Channel page unavailable: HTTP ${response.status}`);
      }
      return parseChannelPage(await response.text(), deps.now());
    } catch (error) {
      last = error;
    }
    if (attempt === 1) await (deps.pause ?? (ms => new Promise(r => setTimeout(r, ms))))(1_500);
  }
  throw last;
}

/** The feed's entries, or the videos page's when the feed fails. Both must belong to this channel.
 * The page lists 30 regular videos, more than the feed's 15 uploads, and gives only coarse ages for older
 * ones, so it adds only videos from the last `pageMaxAgeHours`: the uploads a feed outage would miss. */
async function channelEntries(channel: Channel, deps: DiscoveryDeps, pageMaxAgeHours: number): Promise<{ entries: FeedEntry[]; title: string | null; feedError?: string }> {
  try {
    const feed = parseYouTubeFeed(await downloadFeed(channel.channel_id, deps));
    if (!sameChannel(feed.channelId, channel.channel_id)) throw new Error('Feed belongs to a different channel');
    // Keep only entries that belong to this channel.
    return { entries: feed.entries.filter(entry => sameChannel(entry.channelId, channel.channel_id)), title: feed.channelTitle };
  } catch (feedProblem) {
    const feedError = errorMessage(feedProblem);
    try {
      const now = deps.now();
      const page = await readPage(channel.channel_id, deps);
      if (!sameChannel(page.channelId, channel.channel_id)) throw new Error('Channel page belongs to a different channel');
      if (page.items && !page.known) throw new Error('Channel page format not recognized');
      const since = now.getTime() - pageMaxAgeHours * 3_600_000;
      return { entries: page.entries.filter(entry => Date.parse(entry.publishedAt) > since), title: page.channelTitle, feedError };
    } catch (pageProblem) {
      throw new Error(`${feedError}; ${errorMessage(pageProblem)}`);
    }
  }
}

/** The channel's history with this check added first, capped at one day. */
export function withCheck(history: CheckEntry[] | null | undefined, entry: CheckEntry): CheckEntry[] {
  return [entry, ...(Array.isArray(history) ? history : [])].slice(0, CHECK_HISTORY_MAX);
}

/** Videos published within `backfillDays` before the channel was added, or later. */
export function newVideoRows(channel: Channel, entries: FeedEntry[], backfillDays: number): VideoRow[] {
  const cutoff = Date.parse(channel.added_at) - backfillDays * 86_400_000;
  return entries
    .filter(entry => Date.parse(entry.publishedAt) >= cutoff)
    .map(entry => ({
      video_id: entry.videoId, channel_id: channel.channel_id, title: entry.title,
      url: entry.url, published_at: entry.publishedAt, is_short: entry.isShort,
    }));
}

async function checkChannel(channel: Channel, backfillDays: number, pageMaxAgeHours: number, deps: DiscoveryDeps): Promise<ChannelResult> {
  const checkedAt = deps.now().toISOString();
  try {
    const { entries, title, feedError } = await channelEntries(channel, deps, pageMaxAgeHours);
    const rows = newVideoRows(channel, entries, backfillDays);
    const inserted = await deps.store.insertVideos(rows);
    const fresh = new Set(inserted);
    // Shorts are recorded but never sent for transcripts.
    const messages: PipelineMessage[] = rows
      .filter(row => fresh.has(row.video_id) && row.is_short !== true)
      .map(row => ({ v: 1, type: 'video.found', videoId: row.video_id }));
    if (messages.length) await deps.send(messages);
    const status = feedError ? 'fallback' : 'ok';
    await deps.store.recordCheck(channel.channel_id, {
      ...(title && title !== channel.title ? { title: title.slice(0, 300) } : {}),
      last_checked_at: checkedAt, last_check_status: 'ok', last_check_error: null,
      check_history: withCheck(channel.check_history, { at: checkedAt, status, ...(feedError ? { error: feedError.slice(0, 160) } : {}) }),
    });
    return { channelId: channel.channel_id, status, entries: entries.length, newVideos: inserted.length, ...(feedError ? { error: feedError } : {}) };
  } catch (error) {
    const message = errorMessage(error);
    await deps.store.recordCheck(channel.channel_id, {
      last_checked_at: checkedAt, last_check_status: 'error', last_check_error: message.slice(0, 500),
      check_history: withCheck(channel.check_history, { at: checkedAt, status: 'error', error: message.slice(0, 160) }),
    }).catch(() => undefined);
    return { channelId: channel.channel_id, status: 'error', entries: 0, newVideos: 0, error: message };
  }
}

/** One discovery pass over every enabled channel, six at a time. */
export async function runDiscovery(deps: DiscoveryDeps): Promise<DiscoveryResult> {
  const service = await deps.store.service();
  if (!service.enabled) { log('discovery', 'skipped', { reason: 'disabled' }); return { skipped: 'disabled', channels: [] }; }
  const backfillDays = numberSetting(service, 'backfillDays', 7, 0, 60);
  const pageMaxAgeHours = numberSetting(service, 'pageMaxAgeHours', 48, 1, 168);
  try {
    const sync = await syncFollowedChannels(deps.store, service);
    if (sync && (sync.added || sync.enabled || sync.paused)) log('discovery', 'channels_synced', sync);
  } catch (error) {
    // Reading follows must never stop the feeds that are already collected.
    log('discovery', 'channel_sync_failed', { error: errorMessage(error) });
  }
  const channels = await deps.store.channels();
  const results = await mapLimit(channels, 6, channel => checkChannel(channel, backfillDays, pageMaxAgeHours, deps));
  log('discovery', 'pass', {
    channels: results.length,
    errors: results.filter(r => r.status === 'error').length,
    fallbacks: results.filter(r => r.status === 'fallback').length,
    newVideos: results.reduce((sum, r) => sum + r.newVideos, 0),
  });
  return { channels: results };
}

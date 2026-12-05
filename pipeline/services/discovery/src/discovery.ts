import type { Fetcher } from '../../../shared/db';
import { errorMessage, log, mapLimit } from '../../../shared/log';
import { numberSetting, type ServiceRow } from '../../../shared/service';
import type { PipelineMessage } from '../../../shared/types';
import { parseYouTubeFeed, sameChannel, type FeedEntry } from './feed';

export interface Channel { channel_id: string; title: string | null; added_at: string }
export interface VideoRow {
  video_id: string; channel_id: string; title: string; url: string; published_at: string; is_short: boolean | null;
}
export interface ChannelCheck { title?: string; last_checked_at: string; last_check_status: 'ok' | 'error'; last_check_error: string | null }

/** Everything discovery needs from the database. */
export interface DiscoveryStore {
  service(): Promise<ServiceRow>;
  channels(): Promise<Channel[]>;
  /** Inserts new videos and returns only the IDs that did not exist before. */
  insertVideos(rows: VideoRow[]): Promise<string[]>;
  recordCheck(channelId: string, check: ChannelCheck): Promise<void>;
}

export interface DiscoveryDeps {
  store: DiscoveryStore;
  fetcher: Fetcher;
  send: (messages: PipelineMessage[]) => Promise<void>;
  now: () => Date;
  pause?: (ms: number) => Promise<void>;
}

export interface ChannelResult { channelId: string; status: 'ok' | 'error'; entries: number; newVideos: number; error?: string }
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

async function checkChannel(channel: Channel, backfillDays: number, deps: DiscoveryDeps): Promise<ChannelResult> {
  const checkedAt = deps.now().toISOString();
  try {
    const feed = parseYouTubeFeed(await downloadFeed(channel.channel_id, deps));
    if (!sameChannel(feed.channelId, channel.channel_id)) throw new Error('Feed belongs to a different channel');
    // Keep only entries that belong to this channel.
    const entries = feed.entries.filter(entry => sameChannel(entry.channelId, channel.channel_id));
    const rows = newVideoRows(channel, entries, backfillDays);
    const inserted = await deps.store.insertVideos(rows);
    const fresh = new Set(inserted);
    // Shorts are recorded but never sent for transcripts.
    const messages: PipelineMessage[] = rows
      .filter(row => fresh.has(row.video_id) && row.is_short !== true)
      .map(row => ({ v: 1, type: 'video.found', videoId: row.video_id }));
    if (messages.length) await deps.send(messages);
    await deps.store.recordCheck(channel.channel_id, {
      ...(feed.channelTitle && feed.channelTitle !== channel.title ? { title: feed.channelTitle.slice(0, 300) } : {}),
      last_checked_at: checkedAt, last_check_status: 'ok', last_check_error: null,
    });
    return { channelId: channel.channel_id, status: 'ok', entries: feed.entries.length, newVideos: inserted.length };
  } catch (error) {
    const message = errorMessage(error);
    await deps.store.recordCheck(channel.channel_id, { last_checked_at: checkedAt, last_check_status: 'error', last_check_error: message.slice(0, 500) })
      .catch(() => undefined);
    return { channelId: channel.channel_id, status: 'error', entries: 0, newVideos: 0, error: message };
  }
}

/** One discovery pass over every enabled channel, six at a time. */
export async function runDiscovery(deps: DiscoveryDeps): Promise<DiscoveryResult> {
  const service = await deps.store.service();
  if (!service.enabled) { log('discovery', 'skipped', { reason: 'disabled' }); return { skipped: 'disabled', channels: [] }; }
  const backfillDays = numberSetting(service, 'backfillDays', 7, 0, 60);
  const channels = await deps.store.channels();
  const results = await mapLimit(channels, 6, channel => checkChannel(channel, backfillDays, deps));
  log('discovery', 'pass', {
    channels: results.length,
    errors: results.filter(r => r.status === 'error').length,
    newVideos: results.reduce((sum, r) => sum + r.newVideos, 0),
  });
  return { channels: results };
}

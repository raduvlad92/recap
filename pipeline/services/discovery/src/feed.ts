import { decodeEntities } from '../../../shared/segments';
import { VIDEO_ID } from '../../../shared/types';

export interface FeedEntry {
  videoId: string;
  title: string;
  publishedAt: string;
  url: string;
  /** True when the feed links the entry as a Short; null when it does not say. */
  isShort: boolean | null;
  /** The entry's own channel ID, when the feed gives one. */
  channelId: string | null;
}

export interface ParsedFeed { channelId: string | null; channelTitle: string | null; entries: FeedEntry[]; invalid: number }

const tag = (xml: string, name: string): string | null => {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? decodeEntities(m[1]!.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).replace(/\s+/g, ' ').trim() : null;
};

/** YouTube's feed header gives the channel ID without its "UC" prefix; entries give it in full. */
export function sameChannel(feedId: string | null, expected: string): boolean {
  return feedId === null || feedId === expected || 'UC' + feedId === expected;
}

/** Parse a YouTube channel Atom feed (https://www.youtube.com/feeds/videos.xml?channel_id=…). */
export function parseYouTubeFeed(xml: string): ParsedFeed {
  const head = xml.split('<entry>')[0] ?? '';
  const entries: FeedEntry[] = [];
  let invalid = 0;
  for (const match of xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)) {
    const block = match[1]!;
    const videoId = tag(block, 'yt:videoId');
    const entryChannel = tag(block, 'yt:channelId');
    const published = tag(block, 'published');
    const link = /<link\s+rel="alternate"\s+href="([^"]+)"/.exec(block)?.[1] ?? '';
    const time = published ? Date.parse(published) : NaN;
    if (!videoId || !VIDEO_ID.test(videoId) || !Number.isFinite(time)) { invalid++; continue; }
    const title = (tag(block, 'title') || 'Untitled video').slice(0, 500);
    entries.push({
      videoId,
      title,
      publishedAt: new Date(time).toISOString(),
      url: 'https://www.youtube.com/watch?v=' + videoId,
      isShort: link.includes('/shorts/') ? true : null,
      channelId: entryChannel,
    });
  }
  return { channelId: tag(head, 'yt:channelId'), channelTitle: tag(head, 'title'), entries, invalid };
}

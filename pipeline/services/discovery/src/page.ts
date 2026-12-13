/** Fallback for when a channel's public feed fails (YouTube returned 503 for most feeds on
 * 12 December 2026 while channel pages loaded). Reads the channel's public videos page, which
 * lists its latest regular videos (Shorts and live streams are on other tabs). The page gives an
 * age such as "14 hours ago", not an exact time, so publishedAt is the latest time that age allows. */
import { VIDEO_ID } from '../../../shared/types';
import type { FeedEntry } from './feed';

/** `items`: list items found on the page; `known`: those in a format this parser reads (videos, whether kept or
 * not). No items means the tab is empty (a Shorts-only channel); items but none known means the layout changed. */
export interface ParsedPage { channelId: string | null; channelTitle: string | null; entries: FeedEntry[]; items: number; known: number }

export const pageUrl = (channelId: string) => `https://www.youtube.com/channel/${channelId}/videos?hl=en&gl=US`;

/** Request headers for the English page without the cookie consent interstitial. */
export const PAGE_HEADERS = {
  'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  'accept-language': 'en-US,en;q=0.9',
  cookie: 'SOCS=CAI; CONSENT=YES+',
};

const UNIT_MS: Record<string, number> = {
  second: 1_000, minute: 60_000, hour: 3_600_000, day: 86_400_000, week: 7 * 86_400_000, month: 30 * 86_400_000, year: 365 * 86_400_000,
};

/** "14 hours ago", "Streamed 2 days ago" -> the time it was published at the latest; null for anything else. */
export function ageToIso(text: string, now: Date): string | null {
  const m = /(\d+)\s+(second|minute|hour|day|week|month|year)s?\s+ago/i.exec(text);
  return m ? new Date(now.getTime() - Number(m[1]) * UNIT_MS[m[2]!.toLowerCase()]!).toISOString() : null;
}

/** What a page without video data was, for the channel's check history. */
export function pageProblem(html: string): string {
  const kind = /not a bot|confirm you(?:'|’|&#39;)re not/i.test(html) ? 'bot check'
    : /consent\.(?:youtube|google)\.com|Before you continue/i.test(html) ? 'consent page' : 'unknown layout';
  return `${kind}, ${Math.round(html.length / 1024)} KB`;
}

/** The JSON the page embeds as `var ytInitialData = {...};` (or `window["ytInitialData"] = {...};`). */
export function initialData(html: string): unknown {
  const marker = /(?:var\s+ytInitialData|window\[["']ytInitialData["']\])\s*=\s*(?=\{)/.exec(html);
  if (!marker) throw new Error(`Channel page has no video data (${pageProblem(html)})`);
  const from = marker.index + marker[0].length;
  const end = html.indexOf(';</script>', from);
  if (end < 0) throw new Error('Channel page video data is incomplete');
  return JSON.parse(html.slice(from, end));
}

/** Members-only videos are listed on the page but have no public transcript (seen on 12 December). */
const membersOnly = (item: Obj): boolean => JSON.stringify(item).includes('MEMBERS_ONLY');

type Obj = Record<string, unknown>;
const obj = (value: unknown): Obj | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Obj : undefined;
const at = (value: unknown, ...path: Array<string | number>): unknown =>
  path.reduce<unknown>((node, key) => node && typeof node === 'object' ? (node as Obj)[key as string] : undefined, value);
const text = (value: unknown): string | null => {
  if (typeof value === 'string') return value;
  const o = obj(value);
  if (!o) return null;
  if (typeof o.content === 'string') return o.content;
  if (typeof o.simpleText === 'string') return o.simpleText;
  if (Array.isArray(o.runs)) return o.runs.map(run => typeof obj(run)?.text === 'string' ? obj(run)!.text as string : '').join('') || null;
  return null;
};

/** Every object under `root` that has `key`, in document order, without descending into matches. */
function findAll(root: unknown, key: string, limit: number): Obj[] {
  const found: Obj[] = [];
  const stack: unknown[] = [root];
  while (stack.length && found.length < limit) {
    const node = stack.pop();
    if (Array.isArray(node)) { for (let i = node.length - 1; i >= 0; i--) stack.push(node[i]); continue; }
    const o = obj(node);
    if (!o) continue;
    if (key in o) { const hit = obj(o[key]); if (hit) found.push(hit); continue; }
    const values = Object.values(o);
    for (let i = values.length - 1; i >= 0; i--) stack.push(values[i]);
  }
  return found;
}

/** One video from either page format: the current lockup view model or the older video renderer. */
function pageVideo(item: Obj, now: Date): Pick<FeedEntry, 'videoId' | 'title' | 'publishedAt'> | null {
  const lockup = obj(at(item, 'content', 'lockupViewModel'));
  if (lockup) {
    if (lockup.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO') return null;
    const meta = obj(at(lockup, 'metadata', 'lockupMetadataViewModel'));
    const rows = at(meta, 'metadata', 'contentMetadataViewModel', 'metadataRows');
    const parts = (Array.isArray(rows) ? rows : []).flatMap(row => {
      const list = at(row, 'metadataParts');
      return Array.isArray(list) ? list : [];
    }).flatMap(part => [obj(part)?.accessibilityLabel, text(obj(part)?.text)]);
    const age = parts.map(value => typeof value === 'string' ? ageToIso(value, now) : null).find(Boolean) ?? null;
    const videoId = typeof lockup.contentId === 'string' ? lockup.contentId : '';
    return videoId && age ? { videoId, title: text(meta?.title) ?? '', publishedAt: age } : null;
  }
  const renderer = obj(at(item, 'content', 'videoRenderer')) ?? obj(item.videoRenderer) ?? item;
  const videoId = typeof renderer.videoId === 'string' ? renderer.videoId : '';
  const age = ageToIso(text(renderer.publishedTimeText) ?? '', now);
  return videoId && age ? { videoId, title: text(renderer.title) ?? '', publishedAt: age } : null;
}

/** Parse the channel videos page. Upcoming premieres and items without an age are left out. */
export function parseChannelPage(html: string, now: Date): ParsedPage {
  const data = initialData(html);
  const channel = obj(at(data, 'metadata', 'channelMetadataRenderer'));
  const items = findAll(data, 'richItemRenderer', 60);
  const list = items.length ? items : findAll(data, 'gridVideoRenderer', 60);
  const entries: FeedEntry[] = [];
  let known = 0;
  for (const item of list) {
    if (obj(at(item, 'content', 'lockupViewModel')) || obj(at(item, 'content', 'videoRenderer')) || typeof item.videoId === 'string') known++;
    if (membersOnly(item)) continue;
    const video = pageVideo(item, now);
    if (!video || !VIDEO_ID.test(video.videoId) || entries.some(e => e.videoId === video.videoId)) continue;
    entries.push({
      videoId: video.videoId, title: (video.title.replace(/\s+/g, ' ').trim() || 'Untitled video').slice(0, 500),
      publishedAt: video.publishedAt, url: 'https://www.youtube.com/watch?v=' + video.videoId, isShort: null, channelId: null,
    });
  }
  return {
    channelId: typeof channel?.externalId === 'string' ? channel.externalId : null,
    channelTitle: typeof channel?.title === 'string' ? channel.title : null,
    entries: entries.slice(0, 30),
    items: list.length,
    known,
  };
}

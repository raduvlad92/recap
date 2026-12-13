import { describe, expect, it } from 'vitest';
import type { ServiceRow } from '../../../shared/service';
import type { PipelineMessage } from '../../../shared/types';
import { CHECK_HISTORY_MAX, feedUrl, followedChannelIds, newVideoRows, runDiscovery, syncFollowedChannels, withCheck, type Channel, type ChannelCheck, type CheckEntry, type DiscoveryStore, type VideoRow } from '../src/discovery';
import { parseYouTubeFeed } from '../src/feed';
import { ageToIso, pageUrl, parseChannelPage } from '../src/page';

const CHANNEL = 'UCeeFfhMcJa1kjtfZAGskOCA';

const feed = (entries: string) => `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns="http://www.w3.org/2005/Atom">
 <yt:channelId>${CHANNEL.slice(2)}</yt:channelId>
 <title>TechLinked</title>
 ${entries}
</feed>`;

const entry = (id: string, title: string, published: string, link = `https://www.youtube.com/watch?v=${id}`) => `
 <entry>
  <id>yt:video:${id}</id>
  <yt:videoId>${id}</yt:videoId>
  <title>${title}</title>
  <link rel="alternate" href="${link}"/>
  <published>${published}</published>
 </entry>`;

describe('parseYouTubeFeed', () => {
  it('reads channel details and entries, decoding entities', () => {
    const parsed = parseYouTubeFeed(feed(
      entry('aaaaaaaaaaa', 'Nvidia &amp; AMD &quot;news&quot;', '2026-12-04T20:00:00+00:00')
      + entry('bbbbbbbbbbb', 'A Short', '2026-12-04T21:00:00+00:00', 'https://www.youtube.com/shorts/bbbbbbbbbbb')
      + entry('bad', 'Broken', 'not a date'),
    ));
    // YouTube's real header omits the UC prefix (seen 5 December 2026).
    expect(parsed.channelId).toBe(CHANNEL.slice(2));
    expect(parsed.channelTitle).toBe('TechLinked');
    expect(parsed.invalid).toBe(1);
    expect(parsed.entries).toEqual([
      { videoId: 'aaaaaaaaaaa', title: 'Nvidia & AMD "news"', publishedAt: '2026-12-04T20:00:00.000Z', url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa', isShort: null, channelId: null },
      { videoId: 'bbbbbbbbbbb', title: 'A Short', publishedAt: '2026-12-04T21:00:00.000Z', url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb', isShort: true, channelId: null },
    ]);
  });
});

describe('newVideoRows', () => {
  it('keeps only videos inside the backfill window', () => {
    const channel: Channel = { channel_id: CHANNEL, title: null, added_at: '2026-12-05T00:00:00Z' };
    const rows = newVideoRows(channel, [
      { videoId: 'aaaaaaaaaaa', title: 'New', publishedAt: '2026-12-01T00:00:00.000Z', url: 'u', isShort: null, channelId: null },
      { videoId: 'ccccccccccc', title: 'Old', publishedAt: '2026-11-20T00:00:00.000Z', url: 'u', isShort: null, channelId: null },
    ], 7);
    expect(rows.map(r => r.video_id)).toEqual(['aaaaaaaaaaa']);
  });
});

function memoryStore(enabled = true) {
  const videos = new Map<string, VideoRow>();
  const checks: Array<[string, ChannelCheck]> = [];
  const store: DiscoveryStore = {
    service: async () => ({ name: 'discovery', enabled, monthly_budget_usd: 0, settings: { backfillDays: 7 } } satisfies ServiceRow),
    channels: async () => [{ channel_id: CHANNEL, title: null, added_at: '2026-12-05T00:00:00Z' }],
    insertVideos: async rows => rows.filter(r => !videos.has(r.video_id)).map(r => { videos.set(r.video_id, r); return r.video_id; }),
    recordCheck: async (id, check) => { checks.push([id, check]); },
    readerFollows: async () => [],
    allChannels: async () => [],
    addChannels: async () => {},
    setEnabled: async () => {},
  };
  return { store, videos, checks };
}

const okFeed = feed(
  entry('aaaaaaaaaaa', 'Normal', '2026-12-04T20:00:00+00:00')
  + entry('bbbbbbbbbbb', 'Short', '2026-12-04T21:00:00+00:00', 'https://www.youtube.com/shorts/bbbbbbbbbbb'),
);

describe('runDiscovery', () => {
  it('records new videos once and sends only non-Shorts for transcripts', async () => {
    const { store, videos, checks } = memoryStore();
    const sent: PipelineMessage[] = [];
    const deps = {
      store, now: () => new Date('2026-12-05T01:00:00Z'), pause: async () => {},
      fetcher: (async (url: string) => { expect(url).toBe(feedUrl(CHANNEL)); return new Response(okFeed); }) as unknown as typeof fetch,
      send: async (m: PipelineMessage[]) => { sent.push(...m); },
    };
    const first = await runDiscovery(deps);
    expect(first.channels[0]).toMatchObject({ status: 'ok', entries: 2, newVideos: 2 });
    expect(sent).toEqual([{ v: 1, type: 'video.found', videoId: 'aaaaaaaaaaa' }]);
    expect(videos.get('bbbbbbbbbbb')?.is_short).toBe(true);
    expect(checks.at(-1)?.[1]).toMatchObject({ title: 'TechLinked', last_check_status: 'ok', last_check_error: null });

    const second = await runDiscovery(deps);
    expect(second.channels[0]).toMatchObject({ newVideos: 0 });
    expect(sent).toHaveLength(1);
  });

  it('retries a failed feed once, tries the videos page, then records the error without throwing', async () => {
    const { store, checks } = memoryStore();
    let calls = 0;
    const result = await runDiscovery({
      store, now: () => new Date('2026-12-05T01:00:00Z'), pause: async () => {}, send: async () => {},
      fetcher: (async () => { calls++; return new Response('nope', { status: 404 }); }) as unknown as typeof fetch,
    });
    expect(calls).toBe(4);
    const error = 'Feed unavailable: HTTP 404; Channel page unavailable: HTTP 404';
    expect(result.channels[0]).toMatchObject({ status: 'error', error });
    expect(checks.at(-1)?.[1]).toMatchObject({ last_check_status: 'error', last_check_error: error,
      check_history: [{ at: '2026-12-05T01:00:00.000Z', status: 'error', error }] });
  });

  it('does nothing while switched off', async () => {
    const { store } = memoryStore(false);
    const result = await runDiscovery({
      store, now: () => new Date(), send: async () => { throw new Error('must not send'); },
      fetcher: (async () => { throw new Error('must not fetch'); }) as unknown as typeof fetch,
    });
    expect(result).toEqual({ skipped: 'disabled', channels: [] });
  });

  it('rejects a feed that belongs to another channel', async () => {
    const { store } = memoryStore();
    const result = await runDiscovery({
      store, now: () => new Date('2026-12-05T01:00:00Z'), send: async () => {},
      fetcher: (async () => new Response(okFeed.replace(CHANNEL.slice(2), 'dBK94H6oZT2Q7l0-b0xmMg'))) as unknown as typeof fetch,
    });
    expect(result.channels[0]).toMatchObject({ status: 'error', error: expect.stringContaining('Feed belongs to a different channel') });
  });
});

/** A channel videos page as YouTube served it on 12 December 2026 (trimmed to the fields that matter). */
const lockup = (id: string, title: string, age: string, type = 'LOCKUP_CONTENT_TYPE_VIDEO') => ({ richItemRenderer: { content: { lockupViewModel: {
  contentId: id, contentType: type,
  metadata: { lockupMetadataViewModel: { title: { content: title }, metadata: { contentMetadataViewModel: { metadataRows: [
    { metadataParts: [{ text: { content: '867K' }, accessibilityLabel: '867 thousand views' }, { text: { content: '14h ago' }, accessibilityLabel: age }] },
  ] } } } },
} } } });
const page = (items: unknown[], channelId = CHANNEL) => `<html><script>var ytInitialData = ${JSON.stringify({
  metadata: { channelMetadataRenderer: { title: 'TechLinked', externalId: channelId } },
  contents: { twoColumnBrowseResultsRenderer: { tabs: [{ tabRenderer: { content: { richGridRenderer: { contents: items } } } }] } },
})};</script></html>`;

describe('channel videos page fallback', () => {
  const now = new Date('2026-12-12T07:24:00Z');

  it('reads ids, titles and ages, and skips upcoming items and other content', () => {
    const parsed = parseChannelPage(page([
      lockup('uuXSg6BG2ZI', 'These Tablets are Lying to You', '14 hours ago'),
      lockup('dDTqIbV0tX0', 'My New TV  is a SCAM', '1 day ago'),
      lockup('PLAYLIST001', 'A playlist', '2 days ago', 'LOCKUP_CONTENT_TYPE_PLAYLIST'),
      lockup('upcoming001', 'Premieres soon', 'Scheduled for 12/14/26'),
      { richItemRenderer: { content: { videoRenderer: { videoId: 'oldRenderer', title: { runs: [{ text: 'Older format' }] }, publishedTimeText: { simpleText: 'Streamed 3 weeks ago' } } } } },
      lockup('uuXSg6BG2ZI', 'Duplicate', '14 hours ago'),
    ]), now);
    expect(parsed).toMatchObject({ channelId: CHANNEL, channelTitle: 'TechLinked', items: 6 });
    expect(parsed.entries.map(e => [e.videoId, e.publishedAt, e.title, e.url, e.isShort])).toEqual([
      ['uuXSg6BG2ZI', '2026-12-11T17:24:00.000Z', 'These Tablets are Lying to You', 'https://www.youtube.com/watch?v=uuXSg6BG2ZI', null],
      ['dDTqIbV0tX0', '2026-12-11T07:24:00.000Z', 'My New TV is a SCAM', 'https://www.youtube.com/watch?v=dDTqIbV0tX0', null],
      ['oldRenderer', '2026-11-21T07:24:00.000Z', 'Older format', 'https://www.youtube.com/watch?v=oldRenderer', null],
    ]);
    expect(ageToIso('5 minutes ago', now)).toBe('2026-12-12T07:19:00.000Z');
    expect(ageToIso('867 thousand views', now)).toBeNull();
    expect(() => parseChannelPage('<html>consent</html>', now)).toThrow('no video data');
  });

  it('finds new uploads from the videos page when the feed returns 503, with the same rules', async () => {
    const { store, videos, checks } = memoryStore();
    const sent: PipelineMessage[] = [];
    const urls: string[] = [];
    const result = await runDiscovery({
      store, now: () => now, pause: async () => {}, send: async m => { sent.push(...m); },
      fetcher: (async (url: string, init?: RequestInit) => {
        urls.push(url);
        if (url === feedUrl(CHANNEL)) return new Response('Service Unavailable', { status: 503 });
        expect(init?.redirect).toBe('manual');
        // Older videos the feed never listed stay out, even inside the backfill window (seen live on 12 December).
        return new Response(page([lockup('uuXSg6BG2ZI', 'New upload', '14 hours ago'), lockup('aaaaaaaaaaa', 'Older', '3 days ago'),
          lockup('ccccccccccc', 'Too old', '3 weeks ago')]));
      }) as unknown as typeof fetch,
    });
    expect(urls).toEqual([feedUrl(CHANNEL), feedUrl(CHANNEL), pageUrl(CHANNEL)]);
    expect(result.channels[0]).toMatchObject({ status: 'fallback', newVideos: 1, error: 'Feed unavailable: HTTP 503' });
    expect([...videos.keys()]).toEqual(['uuXSg6BG2ZI']);
    expect(sent).toEqual([{ v: 1, type: 'video.found', videoId: 'uuXSg6BG2ZI' }]);
    expect(checks.at(-1)?.[1]).toMatchObject({ last_check_status: 'ok', last_check_error: null,
      check_history: [{ at: now.toISOString(), status: 'fallback', error: 'Feed unavailable: HTTP 503' }] });
  });

  it('reads an empty videos tab (a Shorts-only channel), but not a page whose items it cannot read', async () => {
    const run = async (items: unknown[]) => {
      const { store } = memoryStore();
      return (await runDiscovery({
        store, now: () => now, pause: async () => {}, send: async () => {},
        fetcher: (async (url: string) => url === feedUrl(CHANNEL) ? new Response('', { status: 503 }) : new Response(page(items))) as unknown as typeof fetch,
      })).channels[0];
    };
    expect(await run([])).toMatchObject({ status: 'fallback', entries: 0, newVideos: 0 });
    expect(await run([{ richItemRenderer: { content: { somethingNew: {} } } }]))
      .toMatchObject({ status: 'error', error: 'Feed unavailable: HTTP 503; Channel page format not recognized' });
  });

  it('skips members-only videos, which the page lists but which have no public transcript', () => {
    const members = lockup('S6gAI-pMdaY', 'Linus Sits Down With Luke', '14 hours ago') as { richItemRenderer: { content: { lockupViewModel: {
      metadata: { lockupMetadataViewModel: { metadata: { contentMetadataViewModel: { metadataRows: unknown[] } } } } } } } };
    members.richItemRenderer.content.lockupViewModel.metadata.lockupMetadataViewModel.metadata.contentMetadataViewModel.metadataRows
      .push({ badges: [{ badgeViewModel: { badgeText: 'Members only', badgeStyle: 'BADGE_MEMBERS_ONLY' } }] });
    const parsed = parseChannelPage(page([members, lockup('uuXSg6BG2ZI', 'Public', '2 hours ago')]), now);
    expect(parsed.entries.map(e => e.videoId)).toEqual(['uuXSg6BG2ZI']);
    expect(parsed).toMatchObject({ items: 2, known: 2 });
    // A tab of only members-only videos is read, not mistaken for an unknown layout.
    expect(parseChannelPage(page([members]), now)).toMatchObject({ entries: [], items: 1, known: 1 });
  });

  it('tries the page twice and records what came back, one channel at a time', async () => {
    const OTHER = 'UCgeS8J9W62B-uLBgzp14BtQ';
    const { store, checks } = memoryStore();
    store.channels = async () => [CHANNEL, OTHER].map(channel_id => ({ channel_id, title: null, added_at: '2026-12-05T00:00:00Z' }));
    const pages = new Map<string, number>();
    const result = await runDiscovery({
      store, now: () => now, pause: async () => {}, send: async () => {},
      fetcher: (async (url: string) => {
        if (url.includes('/feeds/')) return new Response('', { status: 503 });
        const channel = url.includes(OTHER) ? OTHER : CHANNEL;
        pages.set(channel, (pages.get(channel) ?? 0) + 1);
        // CHANNEL: a page without video data, then a good one. OTHER: a bot check both times.
        if (channel === OTHER) return new Response('<html>Sign in to confirm you’re not a bot</html>');
        return pages.get(channel) === 1 ? new Response('<html>' + 'x'.repeat(2048) + '</html>') : new Response(page([lockup('uuXSg6BG2ZI', 'New', '1 hour ago')]));
      }) as unknown as typeof fetch,
    });
    expect(result.channels.map(c => [c.channelId, c.status, c.newVideos])).toEqual([[CHANNEL, 'fallback', 1], [OTHER, 'error', 0]]);
    expect(checks.find(([id]) => id === OTHER)?.[1].check_history[0]).toMatchObject({
      status: 'error', error: 'Feed unavailable: HTTP 503; Channel page has no video data (bot check, 0 KB)' });
    expect(() => parseChannelPage('<html>' + 'x'.repeat(4096) + '</html>', now)).toThrow('no video data (unknown layout, 4 KB)');
    expect(parseChannelPage(page([lockup('uuXSg6BG2ZI', 'New', '1 hour ago')]).replace('var ytInitialData', 'window["ytInitialData"]'), now).entries)
      .toHaveLength(1);
  });

  it('refuses a videos page for another channel', async () => {
    const { store } = memoryStore();
    const result = await runDiscovery({
      store, now: () => now, pause: async () => {}, send: async () => {},
      fetcher: (async (url: string) => url === feedUrl(CHANNEL) ? new Response('', { status: 503 })
        : new Response(page([lockup('uuXSg6BG2ZI', 'Other', '1 hour ago')], 'UCdBK94H6oZT2Q7l0-b0xmMg'))) as unknown as typeof fetch,
    });
    expect(result.channels[0]).toMatchObject({ status: 'error', error: 'Feed unavailable: HTTP 503; Channel page belongs to a different channel' });
  });

  it('keeps one day of checks, newest first', () => {
    const old: CheckEntry[] = Array.from({ length: CHECK_HISTORY_MAX }, (_, i) => ({ at: `t${i}`, status: 'ok' }));
    const next = withCheck(old, { at: 'now', status: 'error', error: 'x' });
    expect(next).toHaveLength(CHECK_HISTORY_MAX);
    expect(next[0]).toEqual({ at: 'now', status: 'error', error: 'x' });
    expect(next.at(-1)).toEqual({ at: `t${CHECK_HISTORY_MAX - 2}`, status: 'ok' });
    expect(withCheck(null, { at: 'a', status: 'ok' })).toEqual([{ at: 'a', status: 'ok' }]);
  });
});

describe('Workers fetch binding', () => {
  it('calls the fetcher as a plain function, as the Workers runtime requires', async () => {
    const { store } = memoryStore();
    // Mimic the Workers runtime: fetch throws when called with a foreign `this`.
    const strictFetch = function (this: unknown) {
      if (this !== undefined && this !== globalThis) throw new TypeError('Illegal invocation');
      return Promise.resolve(new Response(okFeed));
    } as unknown as typeof fetch;
    const result = await runDiscovery({ store, now: () => new Date('2026-12-05T01:00:00Z'), send: async () => {}, fetcher: strictFetch });
    expect(result.channels[0]).toMatchObject({ status: 'ok', newVideos: 2 });
  });
});

describe('real YouTube feed shape', () => {
  it('accepts the UC-less header and drops entries from another channel', async () => {
    const xml = `<feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns="http://www.w3.org/2005/Atom">
 <id>yt:channel:${CHANNEL.slice(2)}</id>
 <yt:channelId>${CHANNEL.slice(2)}</yt:channelId>
 <title>TechLinked</title>
 <entry><yt:videoId>aaaaaaaaaaa</yt:videoId><yt:channelId>${CHANNEL}</yt:channelId><title>Ours</title>
  <link rel="alternate" href="https://www.youtube.com/watch?v=aaaaaaaaaaa"/><published>2026-12-04T20:00:00+00:00</published></entry>
 <entry><yt:videoId>ccccccccccc</yt:videoId><yt:channelId>UCdBK94H6oZT2Q7l0-b0xmMg</yt:channelId><title>Not ours</title>
  <link rel="alternate" href="https://www.youtube.com/watch?v=ccccccccccc"/><published>2026-12-04T20:00:00+00:00</published></entry>
</feed>`;
    const { store, videos } = memoryStore();
    const result = await runDiscovery({ store, now: () => new Date('2026-12-05T01:00:00Z'), send: async () => {}, fetcher: (async () => new Response(xml)) as unknown as typeof fetch });
    expect(result.channels[0]).toMatchObject({ status: 'ok', entries: 1, newVideos: 1 });
    expect([...videos.keys()]).toEqual(['aaaaaaaaaaa']);
  });
});

describe('channels follow readers', () => {
  const UC = (n: string) => 'UC' + n.repeat(22);
  const readers = [
    { followed: ['a', 'b', 'x'], sources: [
      { id: 'a', platform: 'YouTube', url: `https://www.youtube.com/channel/${UC('a')}` },
      { id: 'b', platform: 'YouTube', url: `https://www.youtube.com/channel/${UC('b')}/videos` },
      { id: 'c', platform: 'YouTube', url: `https://www.youtube.com/channel/${UC('c')}` },
      { id: 'x', platform: 'X', url: 'https://x.com/someone' },
    ] },
    { followed: ['b2'], sources: [{ id: 'b2', platform: 'YouTube', url: `https://www.youtube.com/channel/${UC('b')}` }] },
    { followed: null, sources: 'broken' },
  ];

  it('lists followed YouTube channels, most-followed first', () => {
    expect(followedChannelIds(readers)).toEqual([UC('b'), UC('a')]);
  });

  it('adds and re-enables followed channels, pauses unfollowed ones, and stays off unless asked', async () => {
    const calls: string[] = [];
    const store = {
      ...memoryStore().store,
      readerFollows: async () => readers,
      allChannels: async () => [{ channel_id: UC('a'), enabled: false }, { channel_id: UC('d'), enabled: true }, { channel_id: UC('e'), enabled: false }],
      addChannels: async (ids: string[]) => { calls.push('add ' + ids.join()); },
      setEnabled: async (ids: string[], on: boolean) => { calls.push(`${on ? 'on' : 'off'} ${ids.join()}`); },
    };
    const service = (settings: Record<string, unknown>) => ({ name: 'discovery' as const, enabled: true, monthly_budget_usd: 0, settings });
    expect(await syncFollowedChannels(store, service({}))).toBeNull();
    expect(await syncFollowedChannels(store, service({ followReaders: true }))).toEqual({ added: 1, enabled: 1, paused: 1 });
    expect(calls).toEqual([`add ${UC('b')}`, `on ${UC('a')}`, `off ${UC('d')}`]);
    calls.length = 0;
    expect(await syncFollowedChannels(store, service({ followReaders: true, maxChannels: 1 }))).toEqual({ added: 1, enabled: 0, paused: 1 });
  });
});

describe('followed handle links', () => {
  it('counts a pasted handle link through its resolved channel ID', () => {
    const id = 'UC' + 'b'.repeat(22);
    const readers = [{ sources: [{ id: 's1', platform: 'YouTube', url: 'https://youtube.com/@someone', youtubeChannelId: id }, { id: 's2', platform: 'YouTube', url: 'https://youtube.com/@unresolved' }], followed: ['s1', 's2'] }];
    expect(followedChannelIds(readers)).toEqual([id]);
  });
});

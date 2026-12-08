import { describe, expect, it } from 'vitest';
import type { ServiceRow } from '../../../shared/service';
import type { PipelineMessage } from '../../../shared/types';
import { feedUrl, followedChannelIds, newVideoRows, runDiscovery, syncFollowedChannels, type Channel, type ChannelCheck, type DiscoveryStore, type VideoRow } from '../src/discovery';
import { parseYouTubeFeed } from '../src/feed';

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

  it('retries a failed feed once, then records the error without throwing', async () => {
    const { store, checks } = memoryStore();
    let calls = 0;
    const result = await runDiscovery({
      store, now: () => new Date('2026-12-05T01:00:00Z'), pause: async () => {}, send: async () => {},
      fetcher: (async () => { calls++; return new Response('nope', { status: 404 }); }) as unknown as typeof fetch,
    });
    expect(calls).toBe(2);
    expect(result.channels[0]).toMatchObject({ status: 'error', error: 'Feed unavailable: HTTP 404' });
    expect(checks.at(-1)?.[1]).toMatchObject({ last_check_status: 'error', last_check_error: 'Feed unavailable: HTTP 404' });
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
    expect(result.channels[0]).toMatchObject({ status: 'error', error: 'Feed belongs to a different channel' });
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
    expect(result.channels[0]).toMatchObject({ status: 'ok', entries: 2, newVideos: 1 });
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

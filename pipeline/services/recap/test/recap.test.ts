import { describe, expect, it } from 'vitest';
import type { ServiceRow } from '../../../shared/service';
import { composeRecap, interestScore, interestWords, timestampUrl } from '../src/compose';
import { dueCycle } from '../src/cycle';
import { channelIdFromUrl, sourceChannelId, runRecap, type RecapRow, type RecapStore, type TakeawayRow, type VideoRow } from '../src/recap';

const TL = 'UCeeFfhMcJa1kjtfZAGskOCA';
const GN = 'UChIs72whgZI9w6d6FhwGGHA';
const OTHER = 'UCXuqSBlHAE6Xw-yeJA0Tunw';
const settings = { timezone: 'Europe/Berlin', deliveryTime: '08:00', interests: ['AI & technology'], recapLanguage: 'en', interfaceLanguage: 'en', emailReminder: false };
const reader = {
  user_id: 'user_owner', updated_at: '2026-12-01T00:00:00Z', settings,
  followed: ['s-tl', 's-gn', 's-ltt', 's-x'],
  sources: [
    { id: 's-tl', platform: 'YouTube', name: 'TechLinked', url: `https://www.youtube.com/channel/${TL}` },
    { id: 's-gn', platform: 'YouTube', name: 'GamersNexus', url: `https://www.youtube.com/channel/${GN}` },
    { id: 's-ltt', platform: 'YouTube', name: 'Linus Tech Tips', url: `https://www.youtube.com/channel/${OTHER}` },
    { id: 's-x', platform: 'X', name: 'Someone', url: 'https://x.com/someone' },
    { id: 's-unfollowed', platform: 'YouTube', name: 'Unfollowed', url: 'https://www.youtube.com/channel/UCdBK94H6oZT2Q7l0-b0xmMg' },
  ],
};
const video = (id: string, channel: string, title: string, published: string, isShort: boolean | null = null): VideoRow =>
  ({ video_id: id, channel_id: channel, title, url: `https://www.youtube.com/watch?v=${id}`, published_at: published, is_short: isShort });
const takeaway = (id: number, videoId: string, position: number, text: string): TakeawayRow =>
  ({ id, video_id: videoId, version: 'tk2', position, text, quote: `quote ${id}`, start_seconds: 30 * position });

function store(overrides: Partial<RecapStore> = {}, data: { videos?: VideoRow[]; takeaways?: TakeawayRow[]; included?: string[]; existing?: boolean } = {}) {
  const inserted: RecapRow[] = [];
  const videos = data.videos ?? [];
  const s: RecapStore = {
    service: async () => ({ name: 'recap', enabled: true, monthly_budget_usd: 0, settings: {} } satisfies ServiceRow),
    readers: async () => [reader],
    channels: async () => [TL, GN, 'UCdBK94H6oZT2Q7l0-b0xmMg'].map(id => ({ channel_id: id, title: null, last_checked_at: '2026-12-08T06:45:00Z', last_check_status: 'ok' })),
    hasRecap: async () => data.existing ?? false,
    includedUrls: async () => data.included ?? [],
    videos: async (channels, after, until) => videos.filter(v => channels.includes(v.channel_id) && v.published_at > after && v.published_at <= until),
    takeaways: async ids => (data.takeaways ?? []).filter(t => ids.includes(t.video_id)),
    keywords: async ids => ids.includes('aaaaaaaaaaa') ? [{ video_id: 'aaaaaaaaaaa', name: 'NVIDIA AI', relevance: 0.9 }] : [],
    transcripts: async ids => ids.map(id => ({ video_id: id, status: id === 'ddddddddddd' ? 'no_captions' : 'ready', text_sha256: 'a'.repeat(64) })),
    postsWithoutDrafts: async () => [],
    verdicts: async ids => ids.includes('iiiiiiiiiii') ? [{ video_id: 'iiiiiiiiiii', verdict: 'fail', owner_decision: null }] : [],
    generation: async () => null,
    insert: async row => { inserted.push(row); return true; },
    ...overrides,
  };
  return { s, inserted };
}

describe('dueCycle', () => {
  it('uses the reader’s local delivery time, including daylight saving', () => {
    expect(dueCycle(Date.parse('2026-12-08T07:05:00Z'), 'Europe/Berlin', '08:00'))
      .toEqual({ localDate: '2026-12-08', cutoffAt: '2026-12-08T07:00:00.000Z', periodStart: '2026-12-07T07:00:00.000Z' });
    expect(dueCycle(Date.parse('2026-12-08T06:55:00Z'), 'Europe/Berlin', '08:00').localDate).toBe('2026-12-07');
    expect(dueCycle(Date.parse('2026-07-01T06:30:00Z'), 'Europe/Berlin', '08:00').cutoffAt).toBe('2026-07-01T06:00:00.000Z');
  });
});

describe('helpers', () => {
  it('reads only YouTube channel URLs', () => {
    expect(channelIdFromUrl(`https://www.youtube.com/channel/${TL}`)).toBe(TL);
    expect(channelIdFromUrl(`https://www.youtube.com/channel/${TL}/videos`)).toBe(TL);
    expect(channelIdFromUrl('https://www.youtube.com/@techlinked')).toBeNull();
    expect(channelIdFromUrl(`https://evil.example/channel/${TL}`)).toBeNull();
  });
  it('matches interests as whole words in titles and keywords', () => {
    const words = interestWords(['AI & technology', 'Work & productivity']);
    expect(words).toEqual(['ai', 'technology', 'work', 'productivity']);
    expect(interestScore({ title: 'NVIDIA AI chips', keywords: [] }, words)).toBe(1);
    expect(interestScore({ title: 'Said nothing', keywords: ['Paint'] }, words)).toBe(0);
  });
  it('links each citation to the moment in the video', () => {
    expect(timestampUrl('aaaaaaaaaaa', 61.7)).toBe('https://www.youtube.com/watch?v=aaaaaaaaaaa&t=61s');
    expect(timestampUrl('aaaaaaaaaaa', null)).toBe('https://www.youtube.com/watch?v=aaaaaaaaaaa');
  });
});

describe('runRecap', () => {
  const now = () => new Date('2026-12-08T07:03:00Z');
  const videos = [
    video('aaaaaaaaaaa', GN, 'The trainwreck', '2026-12-07T15:00:00Z'),
    video('bbbbbbbbbbb', TL, 'Monitors again', '2026-12-08T06:00:00Z'),
    video('ccccccccccc', TL, 'Still processing', '2026-12-08T06:50:00Z'),
    video('ddddddddddd', TL, 'No captions here', '2026-12-07T20:00:00Z'),
    video('eeeeeeeeeee', TL, 'A short', '2026-12-07T21:00:00Z', true),
    video('fffffffffff', TL, 'Late but ready', '2026-12-06T10:00:00Z'),
    video('ggggggggggg', TL, 'Already shown', '2026-12-06T09:00:00Z'),
    video('hhhhhhhhhhh', TL, 'After the cutoff', '2026-12-08T07:01:00Z'),
    video('iiiiiiiiiii', TL, 'Nothing passed', '2026-12-08T01:00:00Z'),
  ];
  const takeaways = [
    takeaway(1, 'aaaaaaaaaaa', 2, 'Second point about the testimony'),
    takeaway(2, 'aaaaaaaaaaa', 1, 'First point about the testimony'),
    takeaway(3, 'bbbbbbbbbbb', 1, 'A monitor point'),
    takeaway(4, 'fffffffffff', 1, 'A late point'),
    takeaway(5, 'ggggggggggg', 1, 'Shown yesterday'),
  ];

  it('writes one recap per reader and day from published takeaways', async () => {
    const { s, inserted } = store({}, { videos, takeaways, included: ['https://www.youtube.com/watch?v=ggggggggggg'] });
    const stats = await runRecap({ store: s, now });
    expect(stats).toMatchObject({ enabled: true, readers: 1, due: 1, written: 1, failed: 0 });
    const row = inserted[0]!;
    expect(row).toMatchObject({ reader_id: 'user_owner', local_date: '2026-12-08', cutoff_at: '2026-12-08T07:00:00.000Z', status: 'partial' });
    expect(row.generation).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const { snapshot } = row;
    // Interest match first, then the rest; late arrivals after same-score videos.
    expect(snapshot.topics.map(t => t.title)).toEqual(['The trainwreck', 'Monitors again', 'Late but ready']);
    expect(snapshot.topics[0]!.points.map(p => p.text)).toEqual(['First point about the testimony', 'Second point about the testimony']);
    expect(snapshot.topics[0]!.points[0]!.citations[0]).toMatchObject({ sourceName: 'GamersNexus', evidenceQuote: 'quote 2', url: 'https://www.youtube.com/watch?v=aaaaaaaaaaa&t=30s', lateArrival: false });
    expect(snapshot.topics[2]!.points[0]!.citations[0]!.lateArrival).toBe(true);
    const states = Object.fromEntries(snapshot.allUpdates.map(u => [u.title, u.state]));
    expect(states).toEqual({ 'The trainwreck': 'included', 'Monitors again': 'included', 'Late but ready': 'included', 'Still processing': 'awaiting_review', 'No captions here': 'content_missing', 'Nothing passed': 'available' });
    expect(snapshot.coverage).toMatchObject({ followedSources: 4, checkedSources: 2, includedUpdates: 3, availableUpdates: 6, pendingReviewUpdates: 1, missingContentUpdates: 1 });
    expect(snapshot.coverage.sources.find(c => c.sourceId === 's-ltt')).toMatchObject({ state: 'blocked', reason: 'provider_channel_outside_scope' });
    expect(snapshot.notice).toContain('still being checked');
    expect(snapshot.notice).toContain('1 update has no takeaway that passed the check');
    expect(row.published_at).toBe('2026-12-08T07:03:00.000Z');
  });

  it('keeps quiet days short', async () => {
    const { s, inserted } = store({}, { videos: [], takeaways: [] });
    await runRecap({ store: s, now });
    expect(inserted[0]).toMatchObject({ status: 'quiet' });
    expect(inserted[0]!.snapshot.topics).toEqual([]);
  });

  it('does nothing when switched off, already written, or nothing is followed', async () => {
    const off = store({ service: async () => ({ name: 'recap', enabled: false, monthly_budget_usd: 0, settings: {} }) });
    expect((await runRecap({ store: off.s, now })).enabled).toBe(false);
    const done = store({}, { existing: true });
    expect(await runRecap({ store: done.s, now })).toMatchObject({ due: 0, skipped: 1 });
    expect(done.inserted).toEqual([]);
    const none = store({ readers: async () => [{ ...reader, followed: ['s-x'] }] });
    expect(await runRecap({ store: none.s, now })).toMatchObject({ due: 0, skipped: 1 });
  });

  it('one failing reader does not stop the others', async () => {
    const { s, inserted } = store({ readers: async () => [{ ...reader, user_id: 'user_a' }, { ...reader, user_id: 'user_b' }] }, { videos, takeaways });
    let calls = 0;
    s.insert = async row => { if (calls++ === 0) throw new Error('fence'); inserted.push(row); return true; };
    expect(await runRecap({ store: s, now })).toMatchObject({ written: 1, failed: 1 });
    expect(inserted.map(r => r.reader_id)).toEqual(['user_b']);
  });

  it('caps the recap at five topics', () => {
    const many = Array.from({ length: 7 }, (_, i) => ({
      videoId: `v${i}aaaaaaaaa`, sourceId: 's', sourceName: 'S', title: `Video ${i}`, url: 'https://www.youtube.com/watch?v=x', publishedAt: `2026-12-08T0${i}:00:00.000Z`,
      late: false, content: 'ready' as const, checked: 'done' as const, textSha256: null, keywords: [],
      takeaways: [{ id: i, version: 'tk2', position: 1, text: 'Point', quote: 'q', startSeconds: null }],
    }));
    const { status, snapshot } = composeRecap({ settings, cycle: dueCycle(Date.parse('2026-12-08T07:03:00Z'), 'Europe/Berlin', '08:00'), videos: many, sources: [] });
    expect(status).toBe('ready');
    expect(snapshot.topics).toHaveLength(5);
    expect(snapshot.allUpdates.filter(u => u.state === 'available')).toHaveLength(2);
    expect(snapshot.notice).toContain('2 more updates');
  });
});

describe('pasted handle links', () => {
  it('uses the channel ID the website resolved for a handle link', () => {
    const id = 'UC' + 'a'.repeat(22);
    expect(sourceChannelId({ url: 'https://youtube.com/@someone', youtubeChannelId: id })).toBe(id);
    expect(sourceChannelId({ url: 'https://youtube.com/@someone', youtubeChannelId: 'not-a-channel' })).toBeNull();
    expect(sourceChannelId({ url: 'https://www.youtube.com/channel/' + id })).toBe(id);
  });
});

it('uses the original social permalink and does not repeat a post in a late recap', async () => {
  const id = 'instagram:abc_123', url = 'https://www.instagram.com/p/abc_123/';
  const source = { id: 'ig', platform: 'Instagram', name: 'Studio', url: 'https://www.instagram.com/studio/' };
  const input = {
    readers: async () => [{ ...reader, sources: [source], followed: ['ig'] }],
    channels: async () => [{ channel_id: 'instagram:studio', title: 'Studio', last_checked_at: '2026-12-08T06:45:00Z', last_check_status: 'ok' }],
  };
  const published = { ...video(id, 'instagram:studio', 'Exhibit', '2026-12-07T17:00:00Z'), url };
  const { s, inserted } = store(input, { videos: [published], takeaways: [{ ...takeaway(1, id, 1, 'The exhibit opens Friday.'), start_seconds: null }] });
  await runRecap({ store: s, now: () => new Date('2026-12-08T07:03:00Z') });
  expect(inserted[0]?.snapshot.topics[0]?.points[0]?.citations[0]).toMatchObject({ url, evidenceQuote: 'quote 1' });
  const next = store(input, { videos: [published], takeaways: [takeaway(1, id, 1, 'The exhibit opens Friday.')], included: [url] });
  await runRecap({ store: next.s, now: () => new Date('2026-12-09T07:03:00Z') });
  expect(next.inserted[0]?.snapshot.allUpdates).toEqual([]);
});


it('leaves a post skipped with no transcript out of coverage, so the recap is ready, not partial', async () => {
  const post: VideoRow = { video_id: 'instagram:Dgx1HFnBFfd', channel_id: 'instagram:creator', title: 'Creators Guess Tech Acronyms',
    url: 'https://www.instagram.com/p/Dgx1HFnBFfd/', published_at: '2026-12-07T19:00:00Z', is_short: null, instagram_complete: true };
  const ready = video('aaaaaaaaaaa', TL, 'The trainwreck', '2026-12-07T18:00:00Z');
  const igReader = { ...reader, followed: [...reader.followed, 's-ig'],
    sources: [...reader.sources, { id: 's-ig', platform: 'Instagram', name: 'Creator', url: 'https://www.instagram.com/creator/' }] };
  const failed = (attempts: number, next: string | null) => store({
    readers: async () => [igReader],
    channels: async () => [TL, 'instagram:creator'].map(id => ({ channel_id: id, title: null, last_checked_at: '2026-12-08T06:45:00Z', last_check_status: 'ok' })),
    transcripts: async ids => ids.map(id => id === post.video_id
      ? { video_id: id, status: 'failed', text_sha256: null, attempts, next_attempt_at: next }
      : { video_id: id, status: 'ready', text_sha256: 'a'.repeat(64) }),
  }, { videos: [ready, post], takeaways: [takeaway(1, 'aaaaaaaaaaa', 1, 'One')] });

  // Two failures with a retry due: still being worked on, so the recap says partial as before.
  const early = failed(2, '2026-12-08T09:00:00Z');
  await runRecap({ store: early.s, now: () => new Date('2026-12-08T07:03:00Z') });
  expect(early.inserted[0]!.status).toBe('partial');

  // Three failures (the one later retry pending) or no retry left: skipped, counted only in the notice.
  for (const [attempts, next] of [[3, '2026-12-09T07:20:00Z'], [4, null]] as const) {
    const { s, inserted } = failed(attempts, next);
    await runRecap({ store: s, now: () => new Date('2026-12-08T07:03:00Z') });
    const row = inserted[0]!;
    expect(row.status).toBe('ready');
    expect(row.snapshot.allUpdates.map(u => u.title)).toEqual(['The trainwreck']);
    expect(row.snapshot.coverage).toMatchObject({ availableUpdates: 1, missingContentUpdates: 0 });
    expect(row.snapshot.notice).toContain('1 update was skipped because no transcript could be made.');
  }
});

it('lists a social post with no drafted takeaway without leaving the recap awaiting review', async () => {
  const id = 'instagram:caption';
  const readerWithPost = { ...reader, sources: [{ id: 'ig', platform: 'Instagram', name: 'Studio', url: 'https://instagram.com/studio/' }], followed: ['ig'] };
  const { s, inserted } = store({
    readers: async () => [readerWithPost],
    channels: async () => [{ channel_id: 'instagram:studio', title: 'Studio', last_checked_at: '2026-12-08T06:45:00Z', last_check_status: 'ok' }],
    postsWithoutDrafts: async () => [id],
  }, { videos: [{ ...video(id, 'instagram:studio', 'Exhibit', '2026-12-07T17:00:00Z'), url: 'https://www.instagram.com/p/caption/' }] });
  await runRecap({ store: s, now: () => new Date('2026-12-08T07:03:00Z') });
  expect(inserted[0]).toMatchObject({ status: 'partial', published_at: '2026-12-08T07:03:00.000Z', snapshot: {
    coverage: { pendingReviewUpdates: 0 }, allUpdates: [{ state: 'available' }],
  } });
});

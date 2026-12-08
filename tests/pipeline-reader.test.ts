import { describe, expect, it, vi } from 'vitest';
import { createReaderVideosHandler, followedChannels, formatDuration } from '../netlify/functions/_shared/reader-videos';
import { getPublishedContentProcessing } from '../src/lib/content-processing';
import { mergePipelineVideos } from '../src/lib/pipeline-reader';
import type { PipelineReaderVideo } from '../src/lib/pipeline-reader-types';
import type { SourceUpdate } from '../src/lib/types';
import { getVideoHighlights, getVideoKeywords, hasVideoTranscript } from '../src/lib/video';

const TL = 'UCeeFfhMcJa1kjtfZAGskOCA';
const video = (id: string, extra: Partial<PipelineReaderVideo> = {}): PipelineReaderVideo => ({
  videoId: id, channelId: TL, sourceId: 's-tl', title: 'New title', url: `https://www.youtube.com/watch?v=${id}`, publishedAt: '2026-12-08T00:00:00.000Z',
  isShort: false, duration: '00:05:00', transcript: 'ready', takeawayState: 'ready', keywordState: 'ready',
  takeaways: [{ text: 'A checked point', quote: 'what they said', startSeconds: 42 }], keywords: [{ name: 'NVIDIA', kind: 'organization' }], ...extra,
});
const archived = (id: string): SourceUpdate => ({
  id: 'hourly-1', sourceId: 's-tl', contributorIds: [], title: 'Old title', summary: '', url: `https://www.youtube.com/watch?v=${id}`, publishedAt: '2026-12-08T00:00:00.000Z',
  format: 'video', topics: [], brands: [], sponsors: [], references: [], insights: [], isSample: false,
  videoHighlights: [{ text: 'Old unchecked point' }],
});

describe('Pipeline v2 reader cards', () => {
  it('maps only followed YouTube channel sources', () => {
    const sources = [
      { id: 's-tl', platform: 'YouTube', url: `https://www.youtube.com/channel/${TL}` },
      { id: 's-dup', platform: 'YouTube', url: `https://www.youtube.com/channel/${TL}/videos` },
      { id: 's-off', platform: 'YouTube', url: 'https://www.youtube.com/channel/UChIs72whgZI9w6d6FhwGGHA' },
      { id: 's-x', platform: 'X', url: `https://www.youtube.com/channel/${TL}` },
    ];
    expect([...followedChannels(sources, ['s-tl', 's-dup', 's-x'])]).toEqual([[TL, 's-tl']]);
    expect(formatDuration(3725)).toBe('01:02:05');
  });

  it('replaces an archived card’s results but keeps its identity, and adds new videos', () => {
    const merged = mergePipelineVideos([archived('aaaaaaaaaaa')], [video('aaaaaaaaaaa'), video('bbbbbbbbbbb')]);
    expect(merged.map(u => u.id)).toEqual(['hourly-1', 'v2-bbbbbbbbbbb']);
    expect(getVideoHighlights(merged[0]!)).toEqual([{ text: 'A checked point', quote: 'what they said', startSeconds: 42 }]);
    expect(getVideoKeywords(merged[1]!).map(k => k.label)).toEqual(['NVIDIA']);
    expect(getPublishedContentProcessing(merged[1]!)).toMatchObject({ content: 'ready', recap: 'ready', keywords: 'ready' });
    expect(hasVideoTranscript(merged[1]!)).toBe(true);
    expect(mergePipelineVideos([archived('aaaaaaaaaaa')], undefined)[0]!.pipeline).toBeUndefined();
  });

  it('explains videos that are still being processed or have no transcript', () => {
    const [running] = mergePipelineVideos([], [video('ccccccccccc', { takeaways: [], keywords: [], takeawayState: 'running', keywordState: 'running' })]);
    expect(getPublishedContentProcessing(running!)).toMatchObject({ recap: 'running', keywords: 'running' });
    const [missing] = mergePipelineVideos([], [video('ddddddddddd', { transcript: 'missing', takeaways: [], keywords: [], takeawayState: 'waiting', keywordState: 'waiting' })]);
    expect(getPublishedContentProcessing(missing!)).toMatchObject({ content: 'unavailable', recap: 'unavailable' });
    expect(hasVideoTranscript(missing!)).toBe(false);
  });
});

describe('followed handle links', () => {
  it('maps a pasted handle link through its resolved channel ID', () => {
    const id = 'UC' + 'w'.repeat(22);
    const map = followedChannels([{ id: 's1', platform: 'YouTube', url: 'https://youtube.com/@someone', youtubeChannelId: id }, { id: 's2', platform: 'YouTube', url: 'https://youtube.com/@unresolved' }], ['s1', 's2']);
    expect([...map.entries()]).toEqual([[id, 's1']]);
  });
});

it('opens only a complete guide for a followed channel', async () => {
  const steps = [{ text: 'Lift off the shade.', quote: 'Now lift off the shade.', startSeconds: 30, from: 4, to: 4 }];
  const follows = ['s-tl'];
  const openGuide = vi.fn().mockResolvedValue({ data: [{ steps }], error: null });
  const result = (data: unknown) => ({ data, error: null });
  const services = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    maybeSingle: async () => result({ enabled: true }) };
  const workspace = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    maybeSingle: async () => result({ sources: [{ id: 's-tl', platform: 'YouTube', url: `https://www.youtube.com/channel/${TL}` }], followed: follows }) };
  const videos = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), limit: async () => result([{ channel_id: TL }]) };
  const guides = { select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), limit: openGuide };
  const tables = { pipeline_services: services, reader_workspaces: workspace, pipeline_videos: videos, pipeline_published_guides: guides };
  const db = { from: (table: keyof typeof tables) => tables[table] };
  const handler = createReaderVideosHandler({ verify: async () => 'reader', db: (() => db) as never });
  const request = () => handler(new Request('https://recap.example/api/reader-videos?guide=aaaaaaaaaaa'));
  const response = await request();
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(await response.json()).toEqual({ steps: [{ text: steps[0]!.text, quote: steps[0]!.quote, startSeconds: 30 }] });
  expect(guides.eq).toHaveBeenCalledWith('status', 'complete');
  openGuide.mockResolvedValueOnce(result([]));
  expect((await request()).status).toBe(404);
  follows.pop();
  expect((await request()).status).toBe(404);
  expect(openGuide).toHaveBeenCalledTimes(2);
});

it('keeps saved post IDs while adding checked post text and untimed findings', () => {
  const url = 'https://www.instagram.com/reel/abc_123/';
  const discovery = video('instagram:abc_123', {
    channelId: 'instagram:studio', sourceId: 'ig', url, postText: 'The exhibit opens Friday.',
    takeaways: [{ text: 'The exhibit opens Friday.', quote: 'The exhibit opens Friday.', startSeconds: null }],
  });
  const old = { ...archived('aaaaaaaaaaa'), sourceId: 'ig', url: 'https://instagram.com/p/abc_123/?igsh=1', format: 'post' as const };
  const [matched] = mergePipelineVideos([old], [discovery]);
  expect(matched).toMatchObject({ id: old.id, content: discovery.postText, format: 'post' });
  expect(getVideoHighlights(matched!)).toEqual([{ text: 'The exhibit opens Friday.', quote: 'The exhibit opens Friday.' }]);
  expect(mergePipelineVideos([], [discovery])[0]).toMatchObject({ format: 'post', content: discovery.postText, url });
  expect([...followedChannels([
    { id: 'ig', platform: 'Instagram', url: 'https://www.instagram.com/studio/' },
    { id: 'li', platform: 'LinkedIn', url: 'https://www.linkedin.com/company/studio' },
  ], ['ig'])]).toEqual([['instagram:studio', 'ig']]);
});

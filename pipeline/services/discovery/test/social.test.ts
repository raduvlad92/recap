import { describe, expect, it } from 'vitest';
import { parseMessage } from '../../../shared/types';
import { instagramMedia, settledUsage, socialInput, socialRows, wantedSocialChannels } from '../src/social';

const now = new Date('2026-12-08T12:00:00Z');
const since_at = '2026-12-06T12:00:00.123+00:00';
const caption = 'The new exhibit opens on Friday. Admission is free.';

describe('public social discovery', () => {
  it('collects follows and explicit pilot channels without confusing a post for a profile', () => {
    const sources = [
      { id: 'ig', platform: 'Instagram', url: 'https://instagram.com/DesignStudio/?tracking=1' },
      { id: 'li', platform: 'LinkedIn', url: 'https://de.linkedin.com/company/design-studio/posts/' },
      { id: 'unfollowed', platform: 'Instagram', url: 'https://instagram.com/other/' },
      { id: 'post', platform: 'Instagram', url: 'https://instagram.com/p/ABC/' },
    ];
    expect(wantedSocialChannels([{ sources, followed: ['ig', 'li', 'post'] }], {
      name: 'discovery', enabled: true, monthly_budget_usd: 1,
      settings: { socialChannels: ['instagram:designstudio', 'instagram:pilot', 'linkedin:company:design-studio', 'instagram:p'] },
    })).toEqual(['instagram:designstudio', 'instagram:pilot', 'linkedin:company:design-studio']);
  });

  it('accepts only recent, attributable Instagram captions and deduplicates aliases', () => {
    const run = { platform: 'instagram' as const, channel_ids: ['instagram:designstudio'], since_at };
    const row = { url: 'https://www.instagram.com/reel/ABC_123/?tracking=1', ownerUsername: 'DesignStudio', timestamp: '2026-12-08T10:00:00Z', caption };
    expect(socialInput(run)).toMatchObject({ username: ['https://www.instagram.com/designstudio/'], resultsLimit: 3, onlyPostsNewerThan: '2026-12-06' });
    expect(socialRows(run, [
      { ...row, ownerUsername: 'someoneelse' }, { ...row, timestamp: '2026-12-05T10:00:00Z' }, { ...row, shortCode: 'different' },
      { ...row, url: 'https://instagram.com.evil.example/reel/ABC_123/' }, { ...row, caption: '' }, row,
      { ...row, url: 'https://www.instagram.com/p/ABC_123/' },
    ], now)).toEqual([expect.objectContaining({ video_id: 'instagram:ABC_123', post_text: caption, url: 'https://www.instagram.com/reel/ABC_123/' })]);
  });

  it('maps LinkedIn people and companies to the same canonical post format', () => {
    const run = { platform: 'linkedin' as const, channel_ids: ['linkedin:in:reader', 'linkedin:company:design-studio'], since_at };
    const first = '7412345678901234567', second = '7412345678901234568';
    const row = { linkedinUrl: `https://www.linkedin.com/posts/reader_exhibit-activity-${first}-abcd/?tracking=1`, author: { linkedinUrl: 'https://linkedin.com/in/reader' }, postedAt: { date: '2026-12-08T11:00:00Z' }, content: caption };
    expect(socialInput(run)).toMatchObject({ targetUrls: ['https://www.linkedin.com/in/reader/', 'https://www.linkedin.com/company/design-studio/'], includeReposts: false, scrapeComments: false, postedLimitDate: '2026-12-06T12:00:00.123Z' });
    const posts = socialRows(run, [row, { ...row, linkedinUrl: `https://www.linkedin.com/feed/update/urn:li:activity:${second}/`, author: { url: 'https://www.linkedin.com/company/design-studio/posts' } }], now);
    expect(posts.map(p => [p.channel_id, p.video_id, p.url])).toEqual([
      ['linkedin:in:reader', `linkedin:${first}`, `https://www.linkedin.com/feed/update/urn:li:activity:${first}/`],
      ['linkedin:company:design-studio', `linkedin:${second}`, `https://www.linkedin.com/feed/update/urn:li:activity:${second}/`],
    ]);
    const message = { v: 1, type: 'video.found', videoId: posts[0]!.video_id };
    expect(parseMessage(message)).toEqual(message);
    expect(parseMessage({ ...message, videoId: 'linkedin:/bad' })).toBeNull();
  });
});


it('waits for the terminal provider charge to settle before treating it as actual', () => {
  const run = { id: 'runABC123', status: 'SUCCEEDED', defaultDatasetId: 'dataABC123', usageTotalUsd: 0.00005, finishedAt: '2026-12-08T11:59:30Z' };
  expect(settledUsage(run, now)).toBeNull();
  expect(settledUsage({ ...run, usageTotalUsd: 0.00605 }, new Date('2026-12-08T12:10:00Z'))).toBe(0.00605);
  expect(settledUsage({ ...run, status: 'RUNNING', finishedAt: '2026-12-08T11:50:00Z' }, now)).toBeNull();
});


it('retains a captionless Instagram video and distinguishes a mixed carousel from preview images', () => {
  const url = 'https://www.instagram.com/p/Mixed/';
  const photo = 'https://photo.cdninstagram.com/slide.jpg';
  const video = 'https://video.cdninstagram.com/slide.mp4';
  const row = { url, ownerUsername: 'designstudio', timestamp: '2026-12-08T10:00:00Z' };
  const run = { platform: 'instagram' as const, channel_ids: ['instagram:designstudio'], since_at };
  expect(socialRows(run, [{ ...row, type: 'Video', videoUrl: video, displayUrl: photo, videoDuration: 30 }], now)).toEqual([
    expect.objectContaining({ post_text: '', instagram_media: { kind: 'video', complete: true, assets: [{ type: 'video', url: video, previewUrl: photo, durationSeconds: 30 }] } }),
  ]);
  const childPosts = [{ type: 'Image', displayUrl: photo }, { type: 'Video', videoUrl: video, displayUrl: photo }];
  expect(instagramMedia({ type: 'Sidecar', childPosts, images: [photo, photo] }, url)).toEqual({
    kind: 'carousel', complete: true, assets: [{ type: 'image', url: photo }, { type: 'video', url: video, previewUrl: photo }],
  });
  expect(instagramMedia({ type: 'Sidecar', childPosts: [childPosts[0], { type: 'Video', displayUrl: photo }], images: [photo, photo] }, url)).toMatchObject({ complete: false });
});

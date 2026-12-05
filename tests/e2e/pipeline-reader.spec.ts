import { expect, test } from '@playwright/test';
import { composeDailyBriefing } from '../../netlify/functions/_shared/daily-briefing';
import { createPipelineReaderCardsHandler } from '../../netlify/functions/_shared/pipeline-reader-cards';
import { contentHash } from '../../src/lib/content-processing';
import { createDefaultWorkspace } from '../../src/lib/fixtures';
import type { SourceUpdate } from '../../src/lib/types';

const sourceId = 'pipeline-fixture-channel';
const owner = 'fixture-reader';
const videoId = 'abcdefghijk';
const url = 'https://www.youtube.com/watch?v=' + videoId;
const publishedAt = '2026-12-05T05:30:00Z';
const transcript = 'The AeroBox has a removable filter. The older recorder used separate filter inserts.';
const published = 'The AeroBox has a removable filter.';
const keyword = 'AeroBox';
const legacyFinding = 'The older recorder used separate filter inserts.';
const legacyKeyword = 'Recorder';
const source = { id: sourceId, name: 'Fixture channel', platform: 'YouTube' as const,
  url: 'https://www.youtube.com/channel/UCeeFfhMcJa1kjtfZAGskOCA', creatorIds: [], status: 'ready' as const };
const workspace = { ...createDefaultWorkspace(), customSources: [source], followedSourceIds: [sourceId], followScopes: [{ kind: 'source' as const, id: sourceId }], sourceCollections: [] };
const legacy: SourceUpdate = { id: 'existing-fixture-video', sourceId, url, title: 'Fixture video', publishedAt, format: 'video', isSample: false,
  summary: '', topics: [legacyKeyword], brands: [], sponsors: [], references: [], insights: [], contributorIds: [],
  content: transcript, contentKind: 'transcript', videoFormat: { kind: 'regular', basis: 'provider' },
  videoHighlights: [{ text: legacyFinding }], videoSummary: { ruleVersion: 'takeaways-v1', status: 'ready', captionHash: contentHash(transcript), timingBasis: 'none' },
  videoKeywords: [{ label: legacyKeyword, ranges: [] }], keywordContentHash: contentHash(transcript) };

for (const enabled of [false, true]) {
  test(`takes the reader cards and stored recap from ${enabled ? 'Pipeline v2' : 'the current pipeline'}`, async ({ page }) => {
    const point = enabled ? published : legacyFinding;
    const label = enabled ? keyword : legacyKeyword;
    const cutoffAt = '2026-12-05T07:00:00Z';
    const periodStart = '2026-12-04T07:00:00Z';
    const date = '2026-12-05';
    const snapshotId = '12345678-1111-2222-3333-0123456789ab';
    const result = composeDailyBriefing({ ...(enabled && { pipeline: 'v2' }), settings: workspace.settings, localDate: date, cutoffAt, periodStart,
      sources: [{ sourceId, sourceName: source.name, platform: 'YouTube', state: enabled ? 'partial' : 'checked', checkedAt: publishedAt, reason: null }],
      updates: [{ updateId: legacy.id, sourceId, sourceName: source.name, title: legacy.title, url, publishedAt, state: 'available', lateArrival: false,
        topics: [label], findings: [{ text: point, citation: { updateId: legacy.id, sourceId, sourceName: source.name, title: legacy.title, url, publishedAt,
          lateArrival: false, contentHash: contentHash(transcript), evidenceQuote: point, findingKey: contentHash(point),
          ...(enabled ? { pipelineV2: { videoId, itemId: '1', version: 'tk1', checkerVersion: 'ck1', segmentFrom: 1, segmentTo: 1 } } : { reviewId: snapshotId }) } }] }],
      omittedUpdates: 0, missedCycles: 0 });
    const cards = createPipelineReaderCardsHandler({
      verify: async request => {
        expect(request.headers.get('authorization')).toBe('Bearer fixture-only');
        return owner;
      },
      readPage: async (readerId, before, afterId) => {
        expect([readerId, before, afterId]).toEqual([owner, null, null]);
        return { enabled, videos: enabled ? [{
          videoId, updateId: 'v2-fixture-id', sourceId, url, title: legacy.title, publishedAt, short: false,
          segments: [{ i: 1, start: 15, text: transcript }], takeaways: [{ text: published, startSeconds: 15 }], keywords: [keyword],
        }] : [] };
      },
    });
    await page.clock.setFixedTime(new Date('2026-12-05T07:06:00Z'));
    await page.addInitScript(() => sessionStorage.setItem('therecap.fixture.reader', 'on'));
    const writes: string[] = [];
    await page.route('**/*', async route => {
      const request = route.request();
      const target = new URL(request.url());
      if (request.method() !== 'GET' && request.method() !== 'OPTIONS') writes.push(target.pathname);
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: {
        'access-control-allow-origin': '*', 'access-control-allow-headers': request.headers()['access-control-request-headers'] ?? '*',
      } });
      if (target.hostname === 'therecap-fixture.invalid') {
        const headers = { 'access-control-allow-origin': '*' };
        expect(target.searchParams.get('user_id')).toBe('eq.' + owner);
        if (target.pathname === '/rest/v1/reader_workspaces') return route.fulfill({ headers, json: [{ state: workspace, updated_at: publishedAt }] });
        if (target.pathname === '/rest/v1/reader_source_updates') return route.fulfill({ headers, json: [{ id: legacy.id, published_at: publishedAt, record: legacy }] });
        throw new Error('Unexpected fixture database read: ' + target.pathname);
      }
      if (target.hostname !== '127.0.0.1') return route.abort();
      if (target.pathname === '/api/pipeline-reader-cards') {
        const response = await cards(new Request(request.url(), { headers: request.headers() }));
        return route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() });
      }
      if (target.pathname === '/api/daily-briefings') return route.fulfill({ json: { enabled: true, nextDueAt: null, nextCursor: null, briefings: [{
        id: snapshotId, localDate: date, cutoffAt, periodStart, status: result.status, snapshot: result.snapshot, createdAt: cutoffAt, publishedAt: cutoffAt,
      }] } });
      if (target.pathname.startsWith('/api/')) return route.fulfill({ status: 404 });
      return route.continue();
    });

    const cardResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/pipeline-reader-cards');
    await page.goto('/');
    await page.getByRole('button', { name: 'All updates', exact: true }).click();
    expect((await cardResponse).ok()).toBe(true);
    const card = page.locator('.youtube-card');
    await expect(card).toHaveCount(1);
    await expect(card.getByText(point, { exact: true })).toBeVisible();
    await expect(card.getByText(label, { exact: true })).toBeVisible();
    await expect(card.getByText(enabled ? legacyFinding : published, { exact: true })).toHaveCount(0);
    await expect(card.getByRole('link', { name: 'Watch original' })).toHaveAttribute('href', url);
    if (enabled) await expect(card.getByRole('link', { name: /removable filter.*0:15/i })).toHaveAttribute('href', url + '&t=15s');
    expect(await card.evaluate(node => node.scrollWidth)).toBe(await card.evaluate(node => node.clientWidth));

    await page.getByRole('button', { name: 'Today’s recap', exact: true }).click();
    const briefing = page.locator('.daily-briefings');
    await expect(briefing.getByRole('heading', { name: label })).toBeVisible();
    await expect(briefing.locator('.daily-briefing-point > p')).toHaveText(point);
    await briefing.getByText('Sources and evidence (1)', { exact: true }).click();
    await expect(briefing.locator('blockquote')).toHaveText(point);
    await expect(briefing.getByRole('link', { name: 'Fixture channel: Fixture video' })).toHaveAttribute('href', url);
    expect(await briefing.evaluate(node => node.scrollWidth)).toBe(await briefing.evaluate(node => node.clientWidth));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()!.width);
    expect(writes).toEqual([]);
  });
}

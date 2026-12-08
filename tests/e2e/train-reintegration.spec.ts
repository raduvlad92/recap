import { expect, test, type Page } from '@playwright/test';
import { createDefaultWorkspace } from '../../src/lib/fixtures';
import type { ContentReviewDetail, ContentReviewSummary, VideoReviewTarget } from '../../src/lib/content-review-types';
import type { Creator, Source } from '../../src/lib/types';
import type { PipelineReview } from '../../src/lib/pipeline-review-types';
import type { PipelineReaderVideo } from '../../src/lib/pipeline-reader-types';

async function expectNoOverflow(page: Page, selector: string) {
  await expect(page.locator(selector).first()).toBeVisible();
  expect(await page.locator(selector).evaluateAll(elements => elements.flatMap(element =>
    element.clientWidth > 0 && element.scrollWidth > element.clientWidth + 1
      ? [element.className || element.tagName] : []))).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(page.viewportSize()?.width);
}

test.beforeEach(async ({ page, baseURL }) => {
  await page.route('**/*', route =>
    new URL(route.request().url()).origin === baseURL ? route.continue() : route.abort());
});

test('opens the full ordered guide separately from takeaways on a source card', async ({ page }) => {
  const channelId = 'UC' + 'a'.repeat(22), sourceId = 'lamp-guides', videoId = 'aaaaaaaaaaa';
  const video: PipelineReaderVideo = {
    videoId, channelId, sourceId, title: 'Replace a lamp shade', url: 'https://www.youtube.com/watch?v=' + videoId,
    publishedAt: new Date().toISOString(), isShort: false, transcript: 'ready',
    takeawayState: 'ready', keywordState: 'ready', takeaways: [{ text: 'The shade can be replaced.', quote: 'Replace the shade.', startSeconds: 1 }],
    keywords: [], guideStatus: 'complete',
  };
  const steps = ['Unplug the lamp.', 'Unscrew the collar.', 'Set the collar aside.', 'Lift the old shade off.', 'Fit the new shade.',
    'Screw the collar back on.', 'Plug the lamp back in.', 'Check that the lampshade sits level.'];
  await page.addInitScript(state => localStorage.setItem('therecap.workspace.v1.fixture-reader', JSON.stringify({
    state, dirty: false, updatedAt: null,
  })), {
    ...createDefaultWorkspace(),
    customSources: [{ id: sourceId, name: 'Lamp Guides', platform: 'YouTube', url: 'https://www.youtube.com/channel/' + channelId, creatorIds: [], status: 'ready' }],
    followedSourceIds: [sourceId],
    followScopes: [{ kind: 'source', id: sourceId }],
  });
  const requests: string[] = [];
  await page.route(/\/api\/reader-videos(?:\?|$)/, route => {
    const guideId = new URL(route.request().url()).searchParams.get('guide');
    if (!guideId) return route.fulfill({ json: { enabled: true, videos: [video, {
      ...video, title: 'Partial instructions', videoId: 'bbbbbbbbbbb', url: 'https://www.youtube.com/watch?v=bbbbbbbbbbb', guideStatus: 'incomplete',
    }] } });
    expect(route.request().headers().authorization).toBe('Bearer fixture-only');
    requests.push(guideId);
    return route.fulfill({ json: { steps: steps.map((text, index) => ({ text, quote: text, startSeconds: 5 * index })) } });
  });
  await page.goto('/?fixtureReader');
  const card = page.getByRole('article').filter({ has: page.getByRole('heading', { name: video.title }) });
  const guide = card.locator('details.step-by-step-guide');
  await expect(card.getByText('The shade can be replaced.')).toBeVisible();
  await expect(guide.locator('summary')).toHaveText('Step-by-step guide');
  expect(requests).toEqual([]);
  await guide.locator('summary').click();
  await expect(guide.getByRole('listitem')).toHaveCount(steps.length);
  await expect(guide.getByRole('listitem').last()).toContainText(steps.at(-1)!);
  await expect(guide.getByRole('listitem').last().getByRole('link')).toHaveAttribute('href', video.url + '&t=35s');
  const partial = page.getByRole('article').filter({ has: page.getByRole('heading', { name: 'Partial instructions' }) });
  await partial.getByText('Step-by-step guide').click();
  await expect(partial.getByText('We couldn’t verify every step from the imported source.')).toBeVisible();
  expect(requests).toEqual([videoId]);
  await expectNoOverflow(page, '.step-by-step-guide');
});

test('decides only displayed v2 items with cited evidence at the owner queue', async ({ page }) => {
  const takeaway: PipelineReview = {
    item_type: 'takeaway', item_id: '1', checker_version: 'ck3', revision: '255',
    item: 'The AeroBox has a removable filter.', video_title: 'Fixture hardware teardown',
    video_url: 'https://www.youtube.com/watch?v=abcdefghijk', confidence: 0.455,
    reasons: ['The transcript names the filter but not the brand.'],
    segment_ids: [4], cited_segments: [{ i: 4, start: 92, text: 'You can lift the filter straight out of the AeroBox.' }],
  };
  const keyword: PipelineReview = { ...takeaway, item_type: 'keyword', item: 'AeroBox', confidence: null };
  let items = [takeaway, keyword];
  const decisions: unknown[] = [];
  let rejectOnce = true;
  await page.route('**/api/admin?*', async route => {
    const request = route.request();
    const section = new URL(request.url()).searchParams.get('section');
    if (request.method() === 'GET') {
      expect(request.headers().authorization).toBe('Bearer fixture-only');
      if (section === 'pipeline-reviews') {
        expect(new URL(request.url()).searchParams.has('status')).toBe(false);
        return route.fulfill({ json: { pipelineReviews: items, total: items.length, page: 0, pageSize: 20 } });
      }
      return route.fulfill({ json: {} });
    }
    const { action, ...decision } = request.postDataJSON();
    expect(action).toBe('pipeline_review');
    decisions.push(decision);
    if (decision.decision === 'reject' && rejectOnce) {
      rejectOnce = false;
      return route.fulfill({ status: 409, json: { error: { message: 'This item changed. Refresh the queue.' } } });
    }
    items = items.filter(item => item.item_type !== decision.item_type || item.item_id !== decision.item_id);
    return route.fulfill({ json: { pipelineDecision: decision } });
  });
  await page.goto('/admin/');
  await page.getByRole('button', { name: 'Pipeline v2 review' }).click();
  await expect(page.getByRole('heading', { name: 'Pipeline v2 review' })).toBeVisible();
  const queue = page.getByRole('region', { name: 'Borderline items' });
  const takeawayRow = queue.getByRole('listitem').filter({ hasText: takeaway.item });
  const keywordRow = queue.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'AeroBox', exact: true }) });
  await expect(queue.getByRole('listitem')).toHaveCount(2);
  await expect(takeawayRow.getByText('Checker confidence 45.5%')).toBeVisible();
  await expect(takeawayRow.getByText('The transcript names the filter but not the brand.')).toBeVisible();
  await expect(takeawayRow.getByText('Segment 4 at 1:32')).toBeVisible();
  await expect(takeawayRow.getByText(takeaway.cited_segments[0]!.text, { exact: true })).toBeVisible();
  await expect(takeawayRow.getByRole('link', { name: takeaway.video_title })).toHaveAttribute('href', takeaway.video_url + '&t=92s');
  await expect(keywordRow.getByText('Confidence unavailable')).toBeVisible();
  await expectNoOverflow(page, '.ra-pipeline-review, .ra-pipeline-review blockquote, .ra-review-actions .ra-button');
  expect(decisions).toEqual([]);

  await keywordRow.getByRole('button', { name: 'Reject' }).click();
  await expect(keywordRow.getByRole('alert')).toHaveText('This item changed. Refresh the queue.');
  await expect(queue.getByRole('listitem')).toHaveCount(2);
  await page.getByRole('button', { name: 'Refresh' }).click();
  await keywordRow.getByRole('button', { name: 'Reject' }).click();
  await expect(page.getByRole('status')).toHaveText('Item rejected.');
  await expect(keywordRow).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Pipeline v2 review' })).toBeFocused();
  await takeawayRow.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('No borderline items to review.')).toBeVisible();
  await expect(page.getByRole('status')).toHaveText('Item approved.');
  expect(decisions).toEqual([
    { item_type: 'keyword', item_id: '1', checker_version: 'ck3', revision: '255', decision: 'reject' },
    { item_type: 'keyword', item_id: '1', checker_version: 'ck3', revision: '255', decision: 'reject' },
    { item_type: 'takeaway', item_id: '1', checker_version: 'ck3', revision: '255', decision: 'approve' },
  ]);
});

test('previews a pasted channel and drills down from studio to person to channel', async ({ page }) => {
  const sources: Source[] = [
    { id: 'studio-show', name: 'Studio Show', platform: 'YouTube', url: 'https://www.youtube.com/@StudioShow', creatorIds: ['fixture-studio'], status: 'pending' },
    { id: 'person-show', name: 'Person Show', platform: 'YouTube', url: 'https://www.youtube.com/@PersonShow', creatorIds: ['fixture-person'], status: 'ready' },
  ];
  const creators: Creator[] = [
    { id: 'fixture-studio', name: 'Fixture Studio', kind: 'studio', handle: '@StudioShow', bio: '', color: '#426960', initials: 'FS', sourceIds: sources.map(source => source.id), presenterIds: ['fixture-person'] },
    { id: 'fixture-person', name: 'Fixture Person', kind: 'person', handle: '@PersonShow', bio: '', color: '#426960', initials: 'FP', sourceIds: ['person-show'] },
  ];
  await page.addInitScript(state => {
    localStorage.setItem('therecap.workspace.v1.guest', JSON.stringify({ state, dirty: false, updatedAt: null }));
  }, {
    ...createDefaultWorkspace(),
    customCreators: creators,
    customSources: sources,
    followedSourceIds: sources.map(source => source.id),
  });
  const applicationWrites: string[] = [];
  page.on('request', request => {
    if (new URL(request.url()).pathname.startsWith('/api/') && request.method() !== 'GET') applicationWrites.push(request.url());
  });
  await page.goto('/');
  const menu = page.getByRole('button', { name: 'Open your sources' });
  if (page.viewportSize()!.width < 700) {
    await menu.click();
    await expectNoOverflow(page, 'dialog');
    await page.keyboard.press('Escape');
    await expect(menu).toBeFocused();
    await menu.click();
  }
  await page.getByRole('button', { name: /Fixture Studio/ }).first().click();
  await expect(page.getByRole('heading', { name: 'Fixture Studio' })).toBeVisible();
  await page.getByRole('button', { name: 'Source coverage' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Studio Show' })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Person Show' })).toBeVisible();
  await expectNoOverflow(page, '.source-coverage-row');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Fixture Person', exact: true }).click();
  await page.getByRole('button', { name: 'Source coverage' }).click();
  await expect(dialog.getByRole('heading', { name: 'Person Show' })).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Studio Show' })).toHaveCount(0);
  await dialog.getByRole('button', { name: 'View channel' }).click();
  await expect(page.getByRole('heading', { name: 'Person Show' })).toBeVisible();
  await page.getByRole('button', { name: 'Source coverage' }).click();
  await expect(dialog.getByRole('heading', { name: 'Person Show' })).toBeVisible();
  await page.keyboard.press('Escape');

  if (page.viewportSize()!.width < 700) await menu.click();
  await page.getByRole('button', { name: 'Manage sources', exact: true }).first().click();
  const url = dialog.getByRole('textbox', { name: /Paste a public creator/ });
  await url.fill('https://youtube.com/@ExampleFixture');
  await url.press('Enter');
  await expect(dialog.getByText('https://youtube.com/@ExampleFixture', { exact: true })).toBeVisible();
  await expect(dialog.getByText(/Source not saved/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Add source', exact: true })).toBeVisible();
  await url.press('Enter');
  await expectNoOverflow(page, '.source-link-preview');
  await expectNoOverflow(page, '.topbar');
  expect(applicationWrites).toEqual([]);
});

const day = '2026-11-26';
const createdAt = day + 'T08:00:00Z';
const quote = 'AeroBox includes a replaceable filter tested in the lab.';
const recap: ContentReviewDetail = {
  id: 'recap', origin: 'analysis', kind: 'recap', label: 'Recap to review',
  sourceTitle: 'Fixture video with a deliberately long source title for the mobile layout',
  sourceUrl: 'https://www.youtube.com/watch?v=abcdefghijk', reason: 'Confirm the recap.',
  decisionRequired: 'Check the transcript.', status: 'pending', createdAt, updatedAt: createdAt, qualityScore: 50,
  source: { content: quote, contentKind: 'transcript', contentHash: 'a'.repeat(64), version: 'fixture', current: true, available: true, unavailableReason: null },
  proposal: { highlights: [{ text: 'The lab tested the replaceable filter.', evidenceQuote: quote }] },
  provenance: { availability: 'unavailable', message: null, prompts: [] },
  canApprove: true, canEdit: true, cannotApproveReason: null, resolution: null,
};
const keyword: ContentReviewSummary = {
  id: 'keyword', origin: 'analysis', kind: 'keyword', label: 'AeroBox',
  sourceTitle: recap.sourceTitle, sourceUrl: recap.sourceUrl, reason: 'Exact transcript citation.',
  decisionRequired: 'Verify the keyword.', status: 'pending', createdAt, updatedAt: createdAt, qualityScore: 100,
};

test('clears a scoped fixture day with a keyword batch and an individual recap', async ({ page }) => {
  const remaining = new Set([keyword.id, recap.id]);
  const actions: string[] = [];
  await page.route('**/api/admin?*', async route => {
    const request = route.request();
    expect(request.headers().authorization).toBe('Bearer fixture-only');
    const params = new URL(request.url()).searchParams;
    if (request.method() === 'GET') {
      if (params.get('section') === 'access') return route.fulfill({ json: {} });
      if (params.get('section') === 'review') {
        expect(params.get('id')).toBe(recap.id);
        return route.fulfill({ json: { review: recap } });
      }
      expect(params.get('group')).toBe('source');
      const reviews = [keyword, recap].filter(review => remaining.has(review.id));
      if (params.has('from')) expect(params.get('from')).toBe(day);
      return route.fulfill({ json: { reviews, total: reviews.length, groupTotal: Number(reviews.length > 0), page: 0, pageSize: 6 } });
    }
    const body = request.postDataJSON();
    if (body.action === 'apply_video_reviews') {
      const expected: VideoReviewTarget[] = [{ id: keyword.id, decision: 'approve', expectedUpdatedAt: createdAt }];
      expect(body.targets).toEqual(expected);
      actions.push('keyword batch');
      remaining.delete(keyword.id);
      return route.fulfill({ json: { decisions: [{ id: keyword.id, published: true }] } });
    }
    expect(body).toMatchObject({ id: recap.id, origin: 'analysis', decision: 'approve', expectedUpdatedAt: createdAt });
    actions.push('individual recap');
    remaining.delete(recap.id);
    return route.fulfill({ json: { record: { ...recap, status: 'approved' }, published: true } });
  });

  await page.goto('/admin/?section=reviews&older=1');
  await page.getByLabel('Draft date (UTC)').fill(day);
  await page.getByRole('button', { name: 'Apply date' }).click();
  await expect(page.getByText('2 pending items')).toBeVisible();
  await expectNoOverflow(page, '.ra-review-queue');
  await expectNoOverflow(page, '.ra-review-video');
  await page.getByRole('button', { name: 'Approve grounded keywords (1)' }).click();
  expect(actions).toEqual([]);
  await page.getByRole('button', { name: 'Apply and publish' }).click();
  await expect(page.getByText('1 published, 0 rejected, 0 need attention.')).toBeVisible();
  await page.getByRole('button', { name: /Fixture video.*1 draft/ }).click();
  await page.getByRole('button', { name: /Recap to review/ }).click();
  await expect(page.getByText('The lab tested the replaceable filter.')).toBeVisible();
  await expectNoOverflow(page, '.ra-review-detail');
  await page.getByRole('button', { name: 'Confirm and publish' }).click();
  await expect(page.getByText('0 pending items')).toBeVisible();
  await page.getByRole('button', { name: 'Load remaining reviews' }).click();
  await expect(page.getByRole('heading', { name: 'No pending reviews' })).toBeVisible();
  expect(actions).toEqual(['keyword batch', 'individual recap']);
});

test('opens the one decision by default and reveals older drafts only after opting in', async ({ page }) => {
  const recent = { ...keyword, id: 'uncertain', label: 'Maybe a product name', sourceTitle: 'December video',
    qualityScore: null, createdAt: '2026-12-03T08:00:00Z' };
  await page.route('**/api/admin?*', async route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('section') === 'access') return route.fulfill({ json: {} });
    expect(route.request().method()).toBe('GET');
    expect(params.get('group')).toBe('source');
    expect(params.get('page')).toBe(null);
    const scope = params.get('review_scope');
    expect(['decision', 'older']).toContain(scope);
    return route.fulfill({ json: scope === 'older'
      ? { reviews: [recap, keyword], total: 1449, groupTotal: 196, page: 0, pageSize: 6 }
      : { reviews: [recent], total: 1, groupTotal: 1, page: 0, pageSize: 6 } });
  });
  await page.goto('/admin/?section=reviews');
  await expect(page.getByText('1 pending item', { exact: true })).toBeVisible();
  await expect(page.getByText('AI unsure: your call', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Fixture video/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Next', exact: true })).toBeDisabled();
  await expectNoOverflow(page, '.ra-review-summary');

  await page.getByRole('button', { name: 'Show older unverified drafts' }).click();
  await expect(page.getByText('1,449 pending items', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show older unverified drafts' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: /Fixture video/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /December video/ })).toHaveCount(0);
  await expectNoOverflow(page, '.ra-review-queue');

  await page.goBack();
  await expect(page.getByText('1 pending item', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show older unverified drafts' })).toHaveAttribute('aria-pressed', 'false');
});

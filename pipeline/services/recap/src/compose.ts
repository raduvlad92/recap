/** Builds one reader's daily recap snapshot from published Pipeline v2 items.
 * No model call: takeaways are copied exactly as the checker published them.
 * The snapshot shape is the website's DailyBriefingSnapshot (src/lib/daily-briefing-types.ts). */
import { SOCIAL_POST_ID } from '../../../shared/source-ids';
import type { Cycle } from './cycle';

export interface RecapSettings {
  timezone: string;
  deliveryTime: string;
  recapLanguage: string;
  interfaceLanguage: string;
  interests: string[];
}

export interface RecapTakeaway { id: number; version: string; position: number; text: string; quote: string; startSeconds: number | null }

export interface RecapVideo {
  videoId: string;
  sourceId: string;
  sourceName: string;
  title: string;
  url: string;
  publishedAt: string;
  /** The video was published before this period but had no published takeaways at the previous recap. */
  late: boolean;
  /** `missing`: no usable transcript yet (no captions, unavailable, failed). `skipped`: none is coming
   * (shared/transcript-skip.ts); the update is left out of the recap's coverage and only counted. */
  content: 'ready' | 'pending' | 'missing' | 'skipped';
  /** `done`: the checker decided every takeaway (none may have passed); `pending`: checking or owner review still open. */
  checked: 'pending' | 'done';
  textSha256: string | null;
  takeaways: RecapTakeaway[];
  keywords: string[];
}

export interface SourceCoverage {
  sourceId: string;
  sourceName: string;
  platform: string;
  state: 'checked' | 'partial' | 'blocked' | 'failed' | 'unknown';
  checkedAt: string | null;
  reason: string | null;
}

export interface RecapInput { settings: RecapSettings; cycle: Cycle; videos: RecapVideo[]; sources: SourceCoverage[] }

type UpdateState = 'included' | 'available' | 'awaiting_review' | 'content_missing';
export type RecapStatus = 'ready' | 'partial' | 'quiet' | 'awaiting_review';

export interface Citation {
  updateId: string; sourceId: string; sourceName: string; title: string; url: string; publishedAt: string;
  contentHash: string; evidenceQuote: string; reviewId: string; findingKey: string; lateArrival: boolean;
}
export interface Topic { title: string; points: Array<{ text: string; citations: Citation[] }>; updatedSourceCount: number }
export interface RecapUpdate { updateId: string; sourceId: string; sourceName: string; title: string; url: string; publishedAt: string; state: UpdateState; lateArrival: boolean }

export interface RecapSnapshot {
  version: 1; mode: 'approved_findings'; languageMode: 'original_approved_wording';
  localDate: string; periodStart: string; cutoffAt: string; timezone: string; deliveryTime: string;
  recapLanguage: string; interfaceLanguage: string; interests: string[];
  topics: Topic[];
  coverage: {
    followedSources: number; checkedSources: number; updatedSources: number; includedUpdates: number; availableUpdates: number;
    pendingReviewUpdates: number; missingContentUpdates: number; omittedUpdates: number; sources: SourceCoverage[];
  };
  allUpdates: RecapUpdate[];
  notice: string;
  correction: null;
  pipeline: 'v2';
}

export const MAX_TOPICS = 5;
const MAX_POINTS = 5;
const STOPWORDS = new Set(['and', 'the', 'for', 'with', 'news', 'of', 'in', 'on', 'to', 'a', 'an', '&']);

export const updateId = (videoId: string): string => 'v2-' + videoId;

export function timestampUrl(videoId: string, seconds: number | null): string {
  const base = `https://www.youtube.com/watch?v=${videoId}`;
  return seconds !== null && Number.isFinite(seconds) && seconds >= 0 ? `${base}&t=${Math.floor(seconds)}s` : base;
}

/** Words of the reader's chosen interests, e.g. "AI & technology" -> ai, technology. */
export function interestWords(interests: readonly string[]): string[] {
  const words = interests.flatMap(interest => interest.toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u));
  return [...new Set(words.filter(word => word.length >= 2 && !STOPWORDS.has(word)))];
}

/** How many interest words the video's title or keywords mention (whole words). */
export function interestScore(video: Pick<RecapVideo, 'title' | 'keywords'>, words: readonly string[]): number {
  if (!words.length) return 0;
  const haystack = ' ' + [video.title, ...video.keywords].join(' ').toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ') + ' ';
  return words.filter(word => haystack.includes(' ' + word + ' ')).length;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export function composeRecap(recapInput: RecapInput): { status: RecapStatus; snapshot: RecapSnapshot } {
  // Updates skipped for having no transcript do not count toward coverage, so they cannot make the recap partial.
  const skipped = recapInput.videos.filter(video => video.content === 'skipped' && !video.takeaways.length).length;
  const input = { ...recapInput, videos: recapInput.videos.filter(video => video.content !== 'skipped' || video.takeaways.length) };
  const words = interestWords(input.settings.interests);
  const withFindings = input.videos.filter(video => video.takeaways.length > 0);
  const ranked = withFindings
    .map(video => ({ video, score: interestScore(video, words) }))
    .sort((a, b) => b.score - a.score || Number(a.video.late) - Number(b.video.late)
      || b.video.takeaways.length - a.video.takeaways.length || b.video.publishedAt.localeCompare(a.video.publishedAt))
    .slice(0, MAX_TOPICS)
    .map(entry => entry.video);
  const included = new Set(ranked.map(video => video.videoId));

  const topics: Topic[] = ranked.map(video => ({
    title: video.title,
    updatedSourceCount: 1,
    points: [...video.takeaways].sort((a, b) => a.position - b.position).slice(0, MAX_POINTS).map(takeaway => ({
      text: takeaway.text,
      citations: [{
        updateId: updateId(video.videoId), sourceId: video.sourceId, sourceName: video.sourceName, title: video.title,
        url: SOCIAL_POST_ID.test(video.videoId) ? video.url : timestampUrl(video.videoId, takeaway.startSeconds), publishedAt: video.publishedAt,
        contentHash: video.textSha256 ?? '', evidenceQuote: takeaway.quote.trim().slice(0, 600),
        reviewId: String(takeaway.id), findingKey: `${takeaway.version}:${takeaway.id}`, lateArrival: video.late,
      }],
    })),
  }));

  const allUpdates: RecapUpdate[] = [...input.videos]
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
    .map(video => ({
      updateId: updateId(video.videoId), sourceId: video.sourceId, sourceName: video.sourceName, title: video.title,
      url: video.url, publishedAt: video.publishedAt, lateArrival: video.late,
      state: included.has(video.videoId) ? 'included'
        : video.takeaways.length || video.checked === 'done' ? 'available'
          : video.content === 'missing' ? 'content_missing' : 'awaiting_review',
    }));

  const pending = allUpdates.filter(update => update.state === 'awaiting_review').length;
  const missing = allUpdates.filter(update => update.state === 'content_missing').length;
  const more = withFindings.length - included.size;
  const nonePassed = input.videos.filter(video => !video.takeaways.length && video.checked === 'done' && video.content !== 'missing').length;
  const checked = input.sources.filter(source => source.state === 'checked').length;
  const completedPosts = !pending && input.videos.some(video => SOCIAL_POST_ID.test(video.videoId) && (video.checked === 'done' || video.content === 'missing'));
  const status: RecapStatus = topics.length ? (pending || missing ? 'partial' : 'ready')
    : input.videos.length === 0 ? 'quiet' : completedPosts ? 'partial' : 'awaiting_review';

  const notice: string[] = [];
  if (topics.length) notice.push('Each takeaway passed an independent check against its source evidence. Open a source to see the quote.');
  if (status === 'quiet') notice.push(skipped ? 'No other updates from the channels checked in this period.' : 'No new updates from the channels checked in this period.');
  if (more) notice.push(`${plural(more, 'more update', 'more updates')} with checked takeaways ${more === 1 ? 'is' : 'are'} listed under all updates.`);
  if (pending) notice.push(`${plural(pending, 'update is', 'updates are')} still being checked and will appear in a later recap.`);
  if (nonePassed) notice.push(`${plural(nonePassed, 'update has', 'updates have')} no takeaway that passed the check; ${nonePassed === 1 ? 'it is' : 'they are'} listed under all updates.`);
  if (missing) notice.push(`${plural(missing, 'update has', 'updates have')} no usable source content.`);
  if (skipped) notice.push(`${plural(skipped, 'update was', 'updates were')} skipped because no transcript could be made.`);

  return {
    status,
    snapshot: {
      version: 1, mode: 'approved_findings', languageMode: 'original_approved_wording',
      localDate: input.cycle.localDate, periodStart: input.cycle.periodStart, cutoffAt: input.cycle.cutoffAt,
      timezone: input.settings.timezone, deliveryTime: input.settings.deliveryTime,
      recapLanguage: input.settings.recapLanguage, interfaceLanguage: input.settings.interfaceLanguage,
      interests: [...input.settings.interests],
      topics,
      coverage: {
        followedSources: input.sources.length, checkedSources: checked,
        updatedSources: new Set(input.videos.map(video => video.sourceId)).size,
        includedUpdates: included.size, availableUpdates: allUpdates.length,
        pendingReviewUpdates: pending, missingContentUpdates: missing, omittedUpdates: 0, sources: input.sources,
      },
      allUpdates,
      notice: notice.join(' '),
      correction: null,
      pipeline: 'v2',
    },
  };
}

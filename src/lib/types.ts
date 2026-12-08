import type { PipelineAnalysisState, PipelineReaderVideo } from './pipeline-reader-types';
import type { ContentProcessing } from './processing-types';
export type Platform = 'YouTube' | 'X' | 'Instagram' | 'LinkedIn' | 'Podcast' | 'Substack' | 'Blog';
export interface Creator { id: string; name: string; kind: 'person' | 'studio'; handle: string; bio: string; color: string; initials: string; sourceIds: string[]; presenterIds?: string[]; avatarUrl?: string }
/** `sample` is a legacy storage marker; fictional sources are removed before entering the reader. */
export interface Source { id: string; name: string; url: string; platform: Platform; creatorIds: string[]; status: 'sample' | 'pending' | 'ready' | 'failed'; feedUrl?: string; description?: string; avatarUrl?: string; /** Stable channel ID resolved for a pasted YouTube handle link. */ youtubeChannelId?: string }
export interface Reference { title: string; url: string }
export interface KeywordApprovals { contentHash: string; labels: string[] }
export interface VideoKeyword { label: string; seconds?: number; ranges: Array<{ startSeconds: number; endSeconds: number }> }
export interface VideoSummary { ruleVersion: 'takeaways-v1'; status: 'ready' | 'unavailable'; captionHash: string; timingBasis: 'captions' | 'publisher-chapters' | 'none' }
export interface SourceMedia { type: 'image' | 'video' | 'gif'; url: string; previewUrl?: string; alt?: string; width?: number; height?: number; durationSeconds?: number; variants?: Array<{ url: string; contentType: string; bitrate?: number }> }
/** Unavailable means usable original content was not supplied, not that X confirmed deletion. */
export interface SourcePostReference { status: 'available' | 'unavailable'; postId?: string; url?: string; authorName?: string; authorHandle?: string; publishedAt?: string; text?: string; media?: SourceMedia[]; image?: string; provenance?: 'provider' | 'archive' }
/** A reply can also quote a different post; keep both relationships independent. */
export interface SourcePostContext { reply?: SourcePostReference; quote?: SourcePostReference }
export interface OriginalContent { version: 1; method: 'publisher_feed' | 'public_article' | 'publisher_transcript'; status: 'usable' | 'partial' | 'unavailable' | 'failed' | 'deferred'; reason: string; url?: string; mime?: string; language?: string; contentHash?: string }
/** Provider text kinds stay distinct; speech alone never establishes complete media coverage. */
export interface ContentProvenance {
  version: 1; provider: 'apify'; contract: string;
  primaryKind: 'post_caption' | 'speech_transcript' | 'ocr'; language?: string; complete: false;
  parts: Array<{ kind: 'post_caption' | 'speech_transcript' | 'ocr' | 'translation'; text: string; language?: string; sourceLanguage?: string; startSeconds?: number; durationSeconds?: number }>;
}
export interface SourceUpdate { id: string; sourceId: string; contributorIds: string[]; title: string; summary: string; url: string; publishedAt: string; format: 'video' | 'article' | 'podcast' | 'post'; topics: string[]; brands: string[]; sponsors: string[]; references: Reference[]; insights: string[]; postContext?: SourcePostContext; media?: SourceMedia[]; image?: string; duration?: string; isSample: boolean; coverage?: string; content?: string; contentKind?: 'feed_text' | 'transcript' | 'metadata_only'; originalContent?: OriginalContent; contentProvenance?: ContentProvenance; isShort?: boolean; videoFormat?: { kind: 'short' | 'regular' | 'unknown'; basis: 'provider' | 'canonical_url' | 'watch_page' | 'legacy'; checkedAt?: string }; transcriptSegments?: Array<{ startSeconds: number; text: string; durationSeconds?: number }>; videoHighlights?: Array<{ text: string; startSeconds?: number }>; videoSummary?: VideoSummary; videoKeywords?: VideoKeyword[]; keywordRuleVersion?: 'entities-v2'; keywordContentHash?: string | null; keywordApprovals?: KeywordApprovals; processing?: ContentProcessing; pipeline?: PipelineCard }
/** Pipeline v2 results attached at load time; never saved in the reader's workspace. */
export interface PipelineCard { version: 'v2'; instagramKind?: PipelineReaderVideo['instagramKind']; transcript: PipelineReaderVideo['transcript']; takeawayState: PipelineAnalysisState; keywordState: PipelineAnalysisState; takeaways: PipelineReaderVideo['takeaways']; keywords: PipelineReaderVideo['keywords']; guide?: { videoId: string; status: NonNullable<PipelineReaderVideo['guideStatus']> } }
export interface ReaderSettings { interests: string[]; interfaceLanguage: string; recapLanguage: string; timezone: string; deliveryTime: string; emailReminder: boolean }
export interface FollowScope { kind: 'source' | 'creator'; id: string; sourceIds?: string[] }
export interface SourceCollection { id: string; name: string; sourceIds: string[]; createdAt: string }
export interface SourcePreferences { showShorts: boolean }
export interface WorkspaceState { version: 1; followedSourceIds: string[]; followScopes?: FollowScope[]; savedUpdateIds: string[]; readLaterIds: string[]; settings: ReaderSettings; customSources: Source[]; importedUpdates: SourceUpdate[]; customCreators?: Creator[]; sourceCollections?: SourceCollection[]; activeCollectionId?: string; sourcePreferences?: Record<string, SourcePreferences> }
export interface CollectionResult { source: Source; updates: SourceUpdate[]; notice?: string }
export interface SourceMetadata { name: string; avatarUrl?: string; channelId?: string }
export interface CollectionJob { id: string; status: 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'ABORTED' | 'TIMED-OUT'; datasetId?: string; source: Source; message?: string }

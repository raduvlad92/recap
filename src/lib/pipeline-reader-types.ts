import type { InstagramMedia } from '../../pipeline/shared/instagram-media';
import type { SourceMedia } from './types';

/** Reader-facing Pipeline v2 results (GET /api/reader-videos). Only published items. */
export type PipelineAnalysisState = 'ready' | 'running' | 'waiting' | 'review' | 'empty';
export interface PipelineReaderTakeaway { text: string; quote: string; startSeconds: number | null }
export interface PipelineReaderKeyword { name: string; kind: string }
export type PipelineGuideStatus = 'complete' | 'incomplete';
export interface PipelineGuideStep { text: string; quote: string; startSeconds: number | null }
export interface PipelineReaderVideo {
  videoId: string;
  channelId: string;
  sourceId: string;
  title: string;
  url: string;
  publishedAt: string;
  isShort: boolean;
  duration?: string;
  postText?: string;
  instagramKind?: InstagramMedia['kind'];
  media?: SourceMedia[];
  transcript: 'ready' | 'pending' | 'missing' | 'short';
  takeawayState: PipelineAnalysisState;
  keywordState: PipelineAnalysisState;
  takeaways: PipelineReaderTakeaway[];
  keywords: PipelineReaderKeyword[];
  guideStatus?: PipelineGuideStatus;
}
export interface PipelineReaderPage { enabled: boolean; videos: PipelineReaderVideo[] }
export interface PipelineTranscript { videoId: string; segments: Array<{ start: number; text: string }> }

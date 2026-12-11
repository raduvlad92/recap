export interface PipelineReviewIdentity {
  item_type: 'takeaway' | 'keyword';
  item_id: string;
  checker_version: string;
  revision: string;
}

export interface PipelineReview extends PipelineReviewIdentity {
  item: string;
  video_title: string;
  video_url: string;
  confidence: number | null;
  segment_ids: number[];
  cited_segments: { i: number; start: number; text: string }[];
  /** Why the checker could not confirm the item. */
  reasons?: string[];
}

export type PipelineReviewDecision = 'approve' | 'reject';

/** A video or post skipped with no transcript (pipeline/shared/transcript-skip.ts). */
export interface PipelineSkippedItem {
  video_id: string;
  title: string;
  url: string;
  reason: string;
  attempts: number;
  /** The one remaining automatic retry, if it has not run yet. */
  retry_at: string | null;
  updated_at: string;
}

/** How the queue drains itself: undecided items are rejected after maxAgeHours, and the oldest when more than cap wait. */
export interface PipelineReviewExpiry {
  maxAgeHours: number;
  cap: number;
  /** Items rejected automatically, all time and in the last 24 hours. */
  expired: number;
  expiredLast24h: number;
}

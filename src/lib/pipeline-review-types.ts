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

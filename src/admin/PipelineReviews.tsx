import { useRef, useState } from 'react';
import type { PipelineReview, PipelineReviewDecision } from '../lib/pipeline-review-types';
import { formatTimestamp, getVideoTimestampUrl } from '../lib/video';
import './analysis-reviews.css';

interface Props {
  reviews: PipelineReview[];
  onDecision: (review: PipelineReview, decision: PipelineReviewDecision) => Promise<void>;
}

const percentage = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const reviewKey = (review: PipelineReview) => `${review.item_type}:${review.item_id}:${review.checker_version}`;

export function PipelineReviews({ reviews, onDecision }: Props) {
  const pending = useRef(false);
  const [saving, setSaving] = useState('');
  const [error, setError] = useState<{ key: string; message: string }>();

  async function save(review: PipelineReview, decision: PipelineReviewDecision) {
    if (pending.current) return;
    pending.current = true;
    const key = reviewKey(review);
    setSaving(key);
    setError(undefined);
    try {
      await onDecision(review, decision);
    } catch (problem) {
      if (problem instanceof DOMException && problem.name === 'AbortError') return;
      const message = problem && typeof problem === 'object' && 'message' in problem && typeof problem.message === 'string'
        ? problem.message : 'The decision could not be confirmed. Refresh the queue before trying again.';
      setError({ key, message });
    } finally {
      pending.current = false;
      setSaving('');
    }
  }

  if (!reviews.length) return <p className="ra-review-empty">No borderline items on this page.</p>;

  return <section className="ra-review-queue" aria-label="Borderline items" aria-busy={!!saving}>
    <ul className="ra-review-list ra-pipeline-reviews">
      {reviews.map(review => {
        const key = reviewKey(review);
        const complete = review.cited_segments.length === review.segment_ids.length;
        const first = review.cited_segments[0];
        const evidenceUrl = getVideoTimestampUrl(review.video_url, first?.start ?? 0);
        return <li key={key} className="ra-pipeline-review">
          <div className="ra-pipeline-review-meta">
            <span>{review.item_type === 'takeaway' ? 'Takeaway' : 'Keyword'}</span>
            <span>{review.confidence === null ? 'Confidence unavailable' : `Checker confidence ${percentage.format(review.confidence)}`}</span>
          </div>
          <h2>{review.item}</h2>
          {review.reasons?.length ? <p className="ra-pipeline-reason"><strong>Why it needs you:</strong> {review.reasons.join(' ')}</p> : null}
          {evidenceUrl ? <a href={evidenceUrl} target="_blank" rel="noopener noreferrer">{review.video_title}</a> : <p>{review.video_title}</p>}
          {review.cited_segments.map((segment, index) => <blockquote key={index}>
            <span>Segment {segment.i} at {formatTimestamp(segment.start)}</span>
            <p>{segment.text}</p>
          </blockquote>)}
          {!complete && <p className="ra-note">Some cited evidence is unavailable. Approval requires the complete citation.</p>}
          <div className="ra-review-actions">
            <button type="button" className="ra-button ra-button-primary" disabled={!!saving || !complete}
              onClick={() => void save(review, 'approve')}>Approve</button>
            <button type="button" className="ra-button" disabled={!!saving}
              onClick={() => void save(review, 'reject')}>Reject</button>
            {saving === key && <span role="status">Saving…</span>}
          </div>
          {error?.key === key && <p className="ra-save-error" role="alert">{error.message}</p>}
        </li>;
      })}
    </ul>
  </section>;
}

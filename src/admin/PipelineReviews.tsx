import { useRef, useState } from 'react';
import type { PipelineReview, PipelineReviewDecision, PipelineReviewExpiry, PipelineSkippedItem } from '../lib/pipeline-review-types';
import { formatTimestamp, getVideoTimestampUrl } from '../lib/video';
import './analysis-reviews.css';

interface Props {
  reviews: PipelineReview[];
  onDecision: (review: PipelineReview, decision: PipelineReviewDecision) => Promise<void>;
}

const percentage = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const reviewKey = (review: PipelineReview) => `${review.item_type}:${review.item_id}:${review.checker_version}`;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** How the queue drains itself, and how many items it rejected automatically. */
export function PipelineReviewExpiryNote({ expiry }: { expiry: PipelineReviewExpiry | null | undefined }) {
  if (expiry === undefined) return null;
  if (expiry === null) return <p className="ra-note">Undecided items are rejected automatically and never published. The count of those is unavailable right now.</p>;
  const limit = expiry.cap === 0 ? 'No item waits here.'
    : `At most ${plural(expiry.cap, 'item waits', 'items wait')} here; a newer one rejects the oldest the same way.`;
  return <p className="ra-note">
    Items nobody decides within {plural(expiry.maxAgeHours, 'hour', 'hours')} are rejected automatically and never published. {limit}{' '}
    <strong>Rejected automatically: {expiry.expired} so far, {expiry.expiredLast24h} in the last 24 hours.</strong>
  </p>;
}

const day = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const safeUrl = (url: string) => /^https:\/\//.test(url) ? url : undefined;

/** Videos and posts skipped with no transcript: left out of recap coverage, listed here with the reason. */
export function PipelineSkippedList({ items }: { items: PipelineSkippedItem[] | null | undefined }) {
  if (items === undefined) return null;
  if (items === null) return <p className="ra-note">Items skipped with no transcript could not be read right now.</p>;
  if (!items.length) return null;
  return <section className="ra-pipeline-skipped" aria-label="Skipped: no transcript">
    <h2>Skipped: no transcript ({items.length})</h2>
    <p className="ra-note">These have no usable transcript after their attempts, so recaps leave them out instead of calling themselves partial.</p>
    <ul className="ra-review-list">
      {items.map(item => <li key={item.video_id} className="ra-pipeline-review">
        {safeUrl(item.url) ? <a href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a> : <p>{item.title}</p>}
        <p className="ra-pipeline-reason"><strong>Reason:</strong> {item.reason}{' '}
          {plural(item.attempts, 'attempt', 'attempts')}.{' '}
          {item.retry_at ? `One last automatic retry on ${day.format(new Date(item.retry_at))}.` : 'No further retries.'}</p>
      </li>)}
    </ul>
  </section>;
}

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

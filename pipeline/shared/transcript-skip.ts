/** "Skipped: no transcript" (PM decision, 11 December 2026). After three failed attempts, or once the
 * Transcripts service has stopped retrying, an item has no usable transcript. The recap leaves it out of
 * its coverage instead of calling itself partial, health counts it separately, and the admin review
 * screen lists it with its reason. The one automatic retry a day later still runs; if that fails too,
 * no further attempt is made (TRANSCRIPT_MAX_ATTEMPTS). */

/** Attempts after which an item counts as skipped while its one last retry waits. */
export const SKIP_AFTER_ATTEMPTS = 3;
/** The first try, two backoff retries and the one retry a day later. */
export const TRANSCRIPT_MAX_ATTEMPTS = 4;

const NO_TRANSCRIPT = new Set(['failed', 'no_captions', 'unavailable']);

export interface TranscriptAttempts { status: string; attempts?: number | null; next_attempt_at?: string | null; error?: string | null }

/** No usable transcript is coming: three failed attempts, or no retry left (`next_attempt_at` read and null). */
export function transcriptSkipped(t: TranscriptAttempts): boolean {
  return NO_TRANSCRIPT.has(t.status) && (Number(t.attempts ?? 0) >= SKIP_AFTER_ATTEMPTS || t.next_attempt_at === null);
}

/** Why an item was skipped, in plain words for the admin list. */
export function skipReason(t: TranscriptAttempts): string {
  if (t.status === 'no_captions') return 'The video has no captions.';
  const error = t.error?.trim();
  if (t.status === 'unavailable') return error ? `Unavailable: ${error}.` : 'The original is unavailable.';
  return error ? `${error}.` : 'The transcript could not be made.';
}

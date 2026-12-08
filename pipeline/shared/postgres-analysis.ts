import { INSTAGRAM_POST_ID } from './instagram-media';
import { eq, type Db } from './db';
import { isSegmentArray } from './segments';
import type { Segment } from './types';

/** Shared read helpers for the analysis services' Postgres stores. */

export async function readySegments(db: Db, videoId: string): Promise<Segment[] | null> {
  const row = (await db.select<{ segments: unknown }>('pipeline_transcripts', `select=segments&${eq('video_id', videoId)}&status=eq.ready${INSTAGRAM_POST_ID.test(videoId) ? '&instagram_evidence=eq.true' : ''}`))[0];
  return row && isSegmentArray(row.segments) ? row.segments : null;
}

export async function readySource(db: Db, videoId: string): Promise<{ title: string; segments: Segment[] } | null> {
  const row = (await db.select<{ segments: unknown; pipeline_videos: { title: string } | null }>('pipeline_transcripts',
    `select=segments,pipeline_videos(title)&${eq('video_id', videoId)}&status=eq.ready${INSTAGRAM_POST_ID.test(videoId) ? '&instagram_evidence=eq.true' : ''}`))[0];
  if (!row || !isSegmentArray(row.segments)) return null;
  return { title: row.pipeline_videos?.title ?? 'Untitled video', segments: row.segments };
}

/** pipeline_pending_analysis returns a set of video IDs. */
export async function pendingVideos(db: Db, service: 'takeaways' | 'keywords', version: string, limit: number, now: Date): Promise<string[]> {
  const rows = await db.rpc<Array<string | Record<string, string>>>('pipeline_pending_analysis', {
    p_service: service, p_version: version, p_limit: limit, p_now: now.toISOString(),
  });
  return (rows ?? []).map(row => typeof row === 'string' ? row : String(Object.values(row)[0]));
}

/** Replace every row of one video and version (delete, then insert). */
export async function replaceRows(db: Db, table: 'pipeline_takeaways' | 'pipeline_keywords', videoId: string, version: string, rows: unknown[]): Promise<void> {
  await db.delete(table, `${eq('video_id', videoId)}&${eq('version', version)}`);
  if (rows.length) await db.insert(table, rows);
}

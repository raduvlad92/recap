/** Contracts shared by every pipeline service. See docs/pipeline/DESIGN.md. */

import { SOCIAL_POST_ID, VIDEO_ID } from './source-ids';

export type ServiceName = 'discovery' | 'transcripts' | 'takeaways' | 'keywords' | 'checker' | 'recap' | 'guides';
export type DraftKind = 'takeaways' | 'keywords';

export type PipelineMessage =
  | { v: 1; type: 'video.found'; videoId: string }
  | { v: 1; type: 'transcript.ready'; videoId: string }
  | { v: 1; type: 'drafts.ready'; videoId: string; kind: DraftKind; version: string };

export { CHANNEL_ID, VIDEO_ID } from './source-ids';
export const VERSION = /^[a-z0-9][a-z0-9._:/-]{0,119}$/;

/** A numbered transcript segment. `i` starts at 1; `start` is seconds. */
export interface Segment { i: number; start: number; text: string }

/** Bindings every service has. */
export interface BaseEnv {
  SUPABASE_URL: string;
  SUPABASE_SECRET_KEY: string;
}

/** A video's title and its numbered transcript segments, as the analysis services read them. */
export interface Source { title: string; segments: Segment[] }

/** Returns a valid message or null. Consumers acknowledge null messages. */
export function parseMessage(body: unknown): PipelineMessage | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const m = body as Record<string, unknown>;
  if (m.v !== 1 || typeof m.videoId !== 'string' || !(VIDEO_ID.test(m.videoId) || SOCIAL_POST_ID.test(m.videoId))) return null;
  if (m.type === 'video.found' || m.type === 'transcript.ready') {
    return Object.keys(m).length === 3 ? { v: 1, type: m.type, videoId: m.videoId } : null;
  }
  if (m.type === 'drafts.ready' && (m.kind === 'takeaways' || m.kind === 'keywords')
    && typeof m.version === 'string' && VERSION.test(m.version) && Object.keys(m).length === 5) {
    return { v: 1, type: 'drafts.ready', videoId: m.videoId, kind: m.kind, version: m.version };
  }
  return null;
}

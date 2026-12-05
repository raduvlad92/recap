import { joinedText, parseCaptions, sha256Hex, toSegments } from '../../../shared/segments';
import { VIDEO_ID, type Segment } from '../../../shared/types';

/** What one Apify dataset item means for its video. */
export type ItemOutcome =
  | { status: 'ready'; segments: Segment[]; language: string | null; durationSeconds: number | null; charCount: number; textSha256: string }
  | { status: 'short'; durationSeconds: number | null }
  | { status: 'unavailable'; reason: string }
  | { status: 'no_captions'; durationSeconds: number | null };

const MAX_CHARS = 400_000;
type Item = Record<string, unknown>;

/** The 11-character video ID of a streamers/youtube-scraper item. */
export function itemVideoId(item: Item): string | null {
  for (const key of ['id', 'videoId']) {
    const value = item[key];
    if (typeof value === 'string' && VIDEO_ID.test(value)) return value;
  }
  const url = typeof item.url === 'string' ? item.url : '';
  const match = /[?&]v=([A-Za-z0-9_-]{11})(?:&|$)/.exec(url) ?? /\/shorts\/([A-Za-z0-9_-]{11})(?:[/?]|$)/.exec(url)
    ?? /youtu\.be\/([A-Za-z0-9_-]{11})(?:[/?]|$)/.exec(url);
  return match ? match[1]! : null;
}

/** "HH:MM:SS", "MM:SS", "SS" or a number of seconds. */
export function parseDuration(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? Math.round(value) : null;
  if (typeof value !== 'string' || !/^\d{1,3}(:\d{1,2}){0,2}$/.test(value.trim())) return null;
  return value.trim().split(':').map(Number).reduce((total, part) => total * 60 + part, 0);
}

function pickCaptions(subtitles: unknown): { srt: string; language: string | null } | null {
  if (!Array.isArray(subtitles)) return null;
  const tracks = subtitles
    .filter((entry): entry is Item => !!entry && typeof entry === 'object' && typeof (entry as Item).srt === 'string' && ((entry as Item).srt as string).trim() !== '')
    .map(entry => ({ srt: entry.srt as string, language: typeof entry.language === 'string' ? entry.language.slice(0, 20) : null }));
  return tracks.find(track => track.language?.toLowerCase().startsWith('en')) ?? tracks[0] ?? null;
}

export async function itemOutcome(item: Item): Promise<ItemOutcome> {
  if (item.isMembersOnly === true || item.isPrivate === true) return { status: 'unavailable', reason: 'members-only or private' };
  const durationSeconds = parseDuration(item.duration);
  const url = typeof item.url === 'string' ? item.url : '';
  if (item.isShort === true || item.isShorts === true || url.includes('/shorts/') || (durationSeconds !== null && durationSeconds <= 180)) {
    return { status: 'short', durationSeconds };
  }
  const captions = pickCaptions(item.subtitles);
  const segments = captions ? toSegments(parseCaptions(captions.srt)) : [];
  if (!segments.length) return { status: 'no_captions', durationSeconds };
  const text = joinedText(segments);
  if (text.length > MAX_CHARS) return { status: 'unavailable', reason: 'transcript longer than 400,000 characters' };
  return { status: 'ready', segments, language: captions!.language, durationSeconds, charCount: text.length, textSha256: await sha256Hex(text) };
}

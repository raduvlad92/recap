import type { Segment } from './types';

export interface Cue { start: number; end: number; text: string }

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (match, code: string) => {
    if (code[0] === '#') {
      const n = code[1]?.toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : match;
    }
    return ENTITIES[code.toLowerCase()] ?? match;
  });
}

const clean = (value: string): string => decodeEntities(value.replace(/<[^>]{0,200}>/g, ' ')).replace(/\s+/g, ' ').trim();

function seconds(stamp: string): number | null {
  const m = /^(?:(\d{1,3}):)?(\d{1,2}):(\d{2})[.,](\d{1,3})$/.exec(stamp.trim());
  if (!m) return null;
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]) + Number((m[4] ?? '0').padEnd(3, '0')) / 1000;
}

/** Parse SRT or WebVTT cues. Consecutive repeated lines (rolling captions) are dropped. */
export function parseCaptions(srt: string): Cue[] {
  const lines = srt.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n');
  const cues: Cue[] = [];
  for (let index = 0; index < lines.length; index++) {
    const m = /^(\S+)\s+-->\s+(\S+)/.exec(lines[index]!.trim());
    if (!m) continue;
    const start = seconds(m[1]!), end = seconds(m[2]!);
    const parts: string[] = [];
    while (index + 1 < lines.length && lines[index + 1]!.trim() && !lines[index + 1]!.includes('-->')) parts.push(lines[++index]!);
    const text = clean(parts.join(' '));
    if (start === null || end === null || end < start || !text) continue;
    const previous = cues.at(-1);
    if (previous && previous.text === text) { previous.end = Math.max(previous.end, end); continue; }
    cues.push({ start, end, text });
  }
  return cues.sort((a, b) => a.start - b.start);
}

/** Merge cues into numbered segments of roughly targetChars, preferring to end
 * at sentence punctuation and never exceeding maxChars (unless one cue does). */
export function toSegments(cues: readonly Cue[], targetChars = 300, maxChars = 600): Segment[] {
  const segments: Segment[] = [];
  let text = '', start = 0;
  const flush = () => {
    if (text) segments.push({ i: segments.length + 1, start: Math.round(start * 100) / 100, text });
    text = '';
  };
  for (const cue of cues) {
    if (text && text.length + 1 + cue.text.length > maxChars) flush();
    if (!text) start = cue.start;
    text = text ? text + ' ' + cue.text : cue.text;
    if (text.length >= targetChars && /[.!?…]["')\]]?$/.test(text)) flush();
  }
  flush();
  return segments;
}

/** "[12] text" lines for prompts. */
export function renderSegments(segments: readonly Segment[]): string {
  return segments.map(s => `[${s.i}] ${s.text}`).join('\n');
}

/** Exact text of segments from..to (inclusive, 1-based), or null if out of range. */
export function quoteFor(segments: readonly Segment[], from: number, to: number): string | null {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > segments.length) return null;
  return segments.slice(from - 1, to).map(s => s.text).join(' ');
}

export function joinedText(segments: readonly Segment[]): string {
  return segments.map(s => s.text).join('\n');
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

/** Validates stored segments read back from the database. */
export function isSegmentArray(value: unknown): value is Segment[] {
  return Array.isArray(value) && value.length > 0 && value.every((s, index) => s && typeof s === 'object'
    && (s as Segment).i === index + 1 && Number.isFinite((s as Segment).start) && typeof (s as Segment).text === 'string' && (s as Segment).text.length > 0);
}

/** Split segments into parts whose rendered text stays under maxChars. */
export function splitParts(segments: readonly Segment[], maxChars: number): Segment[][] {
  const parts: Segment[][] = [];
  let current: Segment[] = [], size = 0;
  for (const segment of segments) {
    const length = String(segment.i).length + segment.text.length + 4;
    if (current.length && size + length > maxChars) { parts.push(current); current = []; size = 0; }
    current.push(segment); size += length;
  }
  if (current.length) parts.push(current);
  return parts;
}

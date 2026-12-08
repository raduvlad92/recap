export const INSTAGRAM_POST_ID = /^instagram:[A-Za-z0-9_-]{1,32}$/;
export const MAX_INSTAGRAM_ASSETS = 20;

export interface InstagramAsset {
  type: 'image' | 'video';
  url: string;
  previewUrl?: string;
  durationSeconds?: number;
}

export interface InstagramMedia {
  kind: 'video' | 'carousel' | 'image' | 'unknown';
  assets: InstagramAsset[];
  complete: boolean;
}

export function instagramMediaUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 8000 || /[\s\\\x00-\x1f\x7f]/u.test(value)) return;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash
      && /(^|\.)(cdninstagram\.com|fbcdn\.net)$/i.test(url.hostname)) return url.href;
  } catch { /* Invalid provider input. */ }
}

/** A media draft cannot supersede a caption draft with the same version key. */
export function sourceVersion(version: string, videoId: string): string {
  return INSTAGRAM_POST_ID.test(videoId) ? `${version}:ig1` : version;
}

export const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;
export const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
export const SOCIAL_POST_ID = /^(?:instagram:[A-Za-z0-9_-]{1,32}|linkedin:[0-9]{10,25})$/;
export const SOCIAL_PLATFORMS = ['instagram', 'linkedin'] as const;
export type SocialPlatform = typeof SOCIAL_PLATFORMS[number];

const instagramReserved = new Set(['accounts', 'about', 'developer', 'direct', 'explore', 'p', 'reel', 'reels', 'stories', 'tv', 'web']);
const youtubeChannel = /^https:\/\/(?:www\.|m\.)?youtube\.com\/channel\/(UC[A-Za-z0-9_-]{22})(?:[/?#]|$)/;

function publicUrl(value: unknown): URL | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' && !url.port && !url.username && !url.password ? url : null;
  } catch { return null; }
}

export function socialChannel(platform: SocialPlatform, value: unknown): { id: string; url: string } | null {
  const url = publicUrl(value);
  if (!url) return null;
  if (platform === 'instagram' && /^(?:www\.)?instagram\.com$/.test(url.hostname)) {
    const handle = /^\/([a-z0-9._]{1,30})\/?$/i.exec(url.pathname)?.[1]?.toLowerCase();
    if (handle && !instagramReserved.has(handle)) return { id: `instagram:${handle}`, url: `https://www.instagram.com/${handle}/` };
  }
  if (platform === 'linkedin' && /^(?:[a-z]{2,3}\.)?linkedin\.com$|^www\.linkedin\.com$/.test(url.hostname)) {
    const match = /^\/(in|company)\/([a-z0-9_-]{1,100})(?:\/(?:posts|recent-activity(?:\/all)?))?\/?$/i.exec(url.pathname.toLowerCase());
    if (match) return { id: `linkedin:${match[1]}:${match[2]}`, url: `https://www.linkedin.com/${match[1]}/${match[2]}/` };
  }
  return null;
}

export function socialPost(platform: SocialPlatform, value: unknown): { id: string; url: string } | null {
  const url = publicUrl(value);
  if (!url) return null;
  if (platform === 'instagram' && /^(?:www\.)?instagram\.com$/.test(url.hostname)) {
    const match = /^\/(p|reels?|tv)\/([A-Za-z0-9_-]{1,32})\/?$/.exec(url.pathname);
    if (match) return { id: `instagram:${match[2]}`, url: `https://www.instagram.com/${match[1] === 'reels' ? 'reel' : match[1]}/${match[2]}/` };
  }
  if (platform === 'linkedin' && /^(?:[a-z]{2,3}\.)?linkedin\.com$|^www\.linkedin\.com$/.test(url.hostname)) {
    const id = /^\/feed\/update\/urn:li:activity:([0-9]{10,25})\/?$/.exec(url.pathname)?.[1]
      ?? /^\/posts\/[^/]*-activity-([0-9]{10,25})(?:-[A-Za-z0-9_-]+)?\/?$/.exec(url.pathname)?.[1];
    if (id) return { id: `linkedin:${id}`, url: `https://www.linkedin.com/feed/update/urn:li:activity:${id}/` };
  }
  return null;
}

export function youtubeChannelId(url: unknown): string | null {
  return typeof url === 'string' ? youtubeChannel.exec(url.trim())?.[1] ?? null : null;
}

export function youtubeSourceChannel(source: { url?: unknown; youtubeChannelId?: unknown }): string | null {
  return youtubeChannelId(source.url) ?? (typeof source.youtubeChannelId === 'string' && CHANNEL_ID.test(source.youtubeChannelId) ? source.youtubeChannelId : null);
}

export function sourceChannel(source: { platform?: unknown; url?: unknown; youtubeChannelId?: unknown }): string | null {
  if (source.platform === 'YouTube') return youtubeSourceChannel(source);
  if (source.platform === 'Instagram') return socialChannel('instagram', source.url)?.id ?? null;
  if (source.platform === 'LinkedIn') return socialChannel('linkedin', source.url)?.id ?? null;
  return null;
}

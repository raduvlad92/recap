import type { Creator, Source, SourceMetadata, WorkspaceState } from './types';
import { normalizeSourceUrl } from './domain';

export function isChannelImageUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2000) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && ['yt3.googleusercontent.com', 'yt3.ggpht.com'].includes(url.hostname) && url.pathname.length > 1;
  } catch { return false; }
}

/** A studio uses its own image when known, otherwise an associated channel. */
export function creatorImageUrl(creator: Creator, sources: Source[]): string | undefined {
  if (creator.avatarUrl) return creator.avatarUrl;
  const channels = creator.sourceIds.map(id => sources.find(source => source.id === id)).filter((source): source is Source => !!source?.avatarUrl);
  const identity = (name: string) => name.toLowerCase().replace(/\bstudio\b/g, '').replace(/[^\p{L}\p{N}]/gu, '');
  return channels.find(source => source.platform === 'YouTube' && identity(source.name) === identity(creator.name))?.avatarUrl
    ?? channels.find(source => source.platform === 'YouTube')?.avatarUrl
    ?? channels[0]?.avatarUrl;
}

const CHANNEL_LINK = /^https:\/\/(?:www\.|m\.)?youtube\.com\/channel\/UC[A-Za-z0-9_-]{22}(?:[/?#]|$)/;
const CHANNEL_ID = /^UC[A-Za-z0-9_-]{22}$/;

/** A pasted YouTube link (e.g. /@name) without the stable channel ID the pipeline needs. */
export function needsChannelId(source: Source): boolean {
  return source.platform === 'YouTube' && !source.youtubeChannelId && !CHANNEL_LINK.test(source.url.trim());
}

/** Enrich only the same saved channel; replies cannot replace its identity or state. */
export function withSourceMetadata(state: WorkspaceState, source: Pick<Source, 'id' | 'url'>, metadata: SourceMetadata): WorkspaceState {
  const current = state.customSources.find(item => item.id === source.id && item.url === source.url && item.platform === 'YouTube');
  if (!current) return state;
  const avatar = !current.avatarUrl && isChannelImageUrl(metadata.avatarUrl);
  const channel = needsChannelId(current) && typeof metadata.channelId === 'string' && CHANNEL_ID.test(metadata.channelId);
  if (!avatar && !channel) return state;
  let name = current.name;
  if (avatar) try {
    if (current.name === normalizeSourceUrl(current.url).name) name = metadata.name.trim().slice(0, 200) || current.name;
  } catch { /* Preserve existing operator names and legacy source identities. */ }
  return { ...state, customSources: state.customSources.map(item => item === current ? { ...item, name, ...(avatar ? { avatarUrl: metadata.avatarUrl } : {}), ...(channel ? { youtubeChannelId: metadata.channelId } : {}) } : item) };
}

export async function fetchSourceMetadata(source: Source, signal: AbortSignal): Promise<SourceMetadata> {
  const response = await fetch('/api/source-metadata?url=' + encodeURIComponent(source.url), { signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]) });
  if (!response.ok) throw new Error('The channel image could not be loaded.');
  const { metadata } = await response.json();
  const channelId = typeof metadata?.channelId === 'string' && CHANNEL_ID.test(metadata.channelId) ? metadata.channelId : undefined;
  if (!metadata || typeof metadata.name !== 'string' || (!isChannelImageUrl(metadata.avatarUrl) && !channelId)) throw new Error('The channel did not provide a profile image.');
  return { name: metadata.name.trim().slice(0, 200), ...(isChannelImageUrl(metadata.avatarUrl) ? { avatarUrl: metadata.avatarUrl } : {}), ...(channelId ? { channelId } : {}) };
}

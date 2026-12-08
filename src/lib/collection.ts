import type { Platform } from './types';

export interface CollectionHealth {
  authConfigured: boolean; feedEnabled: boolean; apifyEnabled: boolean; automaticScheduling: boolean;
  platforms: Record<Platform, { configured: boolean; mode: 'feed' | 'apify' | 'unavailable' }>;
}

export function detectCollectionPlatform(value: string): Platform | null {
  try {
    const url = new URL(value), host = url.hostname.toLowerCase().replace(/^www\./, '');
    if (url.protocol !== 'https:') return null;
    if (['youtube.com', 'm.youtube.com', 'youtu.be'].includes(host)) return 'YouTube';
    if (['x.com', 'twitter.com', 'mobile.twitter.com'].includes(host)) return 'X';
    if (host === 'instagram.com') return 'Instagram';
    if (host === 'linkedin.com') return 'LinkedIn';
    if (host.endsWith('.substack.com')) return 'Substack';
    return 'Blog';
  } catch { return null; }
}

async function responseBody(response: Response): Promise<Record<string, unknown>> {
  let data: Record<string, unknown>;
  try { data = await response.json(); } catch { throw new Error('The collection service is unavailable. Open the app through Netlify development or its deployed address.'); }
  if (!response.ok) {
    const error = data.error as { message?: string } | undefined;
    throw new Error(error?.message || 'Collection could not finish. Try again later.');
  }
  return data;
}

export async function getCollectionHealth(): Promise<CollectionHealth> {
  return await responseBody(await fetch('/api/health', { cache: 'no-store' })) as unknown as CollectionHealth;
}

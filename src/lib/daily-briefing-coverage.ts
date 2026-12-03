import type { DailyBriefingSourceCoverage } from './daily-briefing-types';

const notCollectedPlatforms = new Set(['X', 'Instagram']);

export function readerBriefingCoverage(sources: DailyBriefingSourceCoverage[]) {
  const rows = sources.map(source => ({
    sourceId: source.sourceId,
    sourceName: source.sourceName,
    platform: source.platform,
    status: notCollectedPlatforms.has(source.platform) ? 'not_collected' as const
      : source.state === 'blocked' && source.reason === 'provider_channel_outside_scope' ? 'outside_pilot' as const
      : source.state,
  }));
  const inScope = rows.filter(source => source.status !== 'not_collected');
  const checked = inScope.filter(source => source.status === 'checked').length;
  const gap = checked === inScope.length ? null
    : inScope.every(source => source.status === 'failed') ? 'failed' as const : 'partial' as const;
  return { rows, checked, total: inScope.length, notCollected: rows.length - inScope.length, gap };
}

export function readerBriefingNotice(notice: string): string {
  // Saved snapshots may repeat the old all-source count in the generated notice.
  return notice.replace(/(^| )\d+ sources? have incomplete or unknown checks\.(?: |$)/u, '$1').trim();
}

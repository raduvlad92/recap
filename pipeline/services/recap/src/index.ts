import { dbFromEnv, eq, inList, type Db } from '../../../shared/db';
import { loadService } from '../../../shared/service';
import type { BaseEnv } from '../../../shared/types';
import { runRecap, type ChannelRow, type KeywordRow, type RecapRow, type RecapStore, type ReaderRow, type TakeawayRow, type TranscriptRow, type VerdictRow, type VideoRow } from './recap';

export type Env = BaseEnv;

const iso = (value: string) => encodeURIComponent(new Date(value).toISOString());

export function postgresStore(db: Db): RecapStore {
  return {
    service: () => loadService(db, 'recap'),
    readers: () => db.select<ReaderRow>('reader_workspaces',
      'select=user_id,updated_at,settings:state->settings,sources:state->customSources,followed:state->followedSourceIds&order=user_id&limit=2000'),
    channels: () => db.select<ChannelRow>('pipeline_channels', 'select=channel_id,title,last_checked_at,last_check_status&enabled=eq.true'),
    hasRecap: async (readerId, localDate) =>
      (await db.select('daily_briefings', `select=id&${eq('reader_id', readerId)}&${eq('local_date', localDate)}&limit=1`)).length > 0,
    includedUrls: async (readerId, localDate) => {
      const rows = await db.select<{ updates: unknown }>('daily_briefings',
        `select=updates:snapshot->allUpdates&${eq('reader_id', readerId)}&local_date=lt.${localDate}&deleted_at=is.null&order=local_date.desc&limit=3`);
      return rows.flatMap(row => Array.isArray(row.updates) ? row.updates : [])
        .filter((u): u is { url: string; state: string } => !!u && typeof u.url === 'string' && u.state === 'included')
        .map(u => u.url);
    },
    videos: (channelIds, afterIso, untilIso) => db.select<VideoRow>('pipeline_videos',
      `select=video_id,channel_id,title,url,published_at,is_short&${inList('channel_id', channelIds)}&published_at=gt.${iso(afterIso)}&published_at=lte.${iso(untilIso)}&order=published_at.desc&limit=200`),
    takeaways: ids => db.select<TakeawayRow>('pipeline_published_takeaways',
      `select=id,video_id,version,position,text,quote,start_seconds&${inList('video_id', ids)}&order=video_id,position`),
    keywords: ids => db.select<KeywordRow>('pipeline_published_keywords', `select=video_id,name,relevance&${inList('video_id', ids)}`),
    transcripts: ids => db.select<TranscriptRow>('pipeline_transcripts', `select=video_id,status,text_sha256&${inList('video_id', ids)}`),
    postsWithoutDrafts: async ids => {
      const takeaways = await loadService(db, 'takeaways');
      const version = String(takeaways.settings.activeVersion ?? takeaways.settings.version ?? '');
      const filter = `select=video_id&${inList('video_id', ids)}&${eq('version', version)}`;
      const completed = await db.select<{ video_id: string }>('pipeline_analysis_runs', `${filter}&service=eq.takeaways&status=eq.done`);
      if (!completed.length) return [];
      const drafts = await db.select<{ video_id: string }>('pipeline_takeaways', filter);
      const drafted = new Set(drafts.map(row => row.video_id));
      return completed.map(row => row.video_id).filter(id => !drafted.has(id));
    },
    verdicts: async ids => {
      const checker = await loadService(db, 'checker');
      const version = String(checker.settings.activeVersion ?? checker.settings.version ?? '');
      return db.select<VerdictRow>('pipeline_verdicts', `select=video_id,verdict,owner_decision&item_type=eq.takeaway&${eq('checker_version', version)}&${inList('video_id', ids)}`);
    },
    generation: async readerId =>
      (await db.select<{ generation: string }>('daily_briefing_schedules', `select=generation&${eq('reader_id', readerId)}&limit=1`))[0]?.generation ?? null,
    insert: async (row: RecapRow) =>
      (await db.insert('daily_briefings', [row], { onConflict: 'reader_id,local_date', ignoreDuplicates: true })).length > 0,
  };
}

export default {
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    await runRecap({ store: postgresStore(dbFromEnv(env)), now: () => new Date() });
  },
} satisfies ExportedHandler<Env>;

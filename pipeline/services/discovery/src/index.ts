import { dbFromEnv, eq, type Db } from '../../../shared/db';
import { loadService } from '../../../shared/service';
import type { BaseEnv, PipelineMessage } from '../../../shared/types';
import { runDiscovery, type Channel, type DiscoveryStore, type VideoRow } from './discovery';

export interface Env extends BaseEnv {
  TRANSCRIPTS_QUEUE: Queue<PipelineMessage>;
}

export function postgresStore(db: Db): DiscoveryStore {
  return {
    service: () => loadService(db, 'discovery'),
    channels: () => db.select<Channel>('pipeline_channels', 'select=channel_id,title,added_at&enabled=eq.true&order=channel_id'),
    insertVideos: async (rows: VideoRow[]) =>
      (await db.insert<{ video_id: string }>('pipeline_videos', rows, { onConflict: 'video_id', ignoreDuplicates: true })).map(r => r.video_id),
    recordCheck: async (channelId, check) => { await db.update('pipeline_channels', eq('channel_id', channelId), { ...check }); },
  };
}

export default {
  async scheduled(_controller: ScheduledController, env: Env): Promise<void> {
    await runDiscovery({
      store: postgresStore(dbFromEnv(env)),
      fetcher: (input, init) => fetch(input, init),
      send: async messages => { await env.TRANSCRIPTS_QUEUE.sendBatch(messages.map(body => ({ body }))); },
      now: () => new Date(),
    });
  },
} satisfies ExportedHandler<Env>;

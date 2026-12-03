import { readAutomaticVideoPilotStorage } from '../netlify/functions/_shared/automatic-video-pilot-storage';
import { bindingEnv, hostingRpc, type Bindings, type RuntimeControl } from './runtime';

export async function recordScheduledPipelineCheck(event: { cron: string; scheduledTime: number }, bindings: Bindings,
  control: RuntimeControl): Promise<void> {
  if (event.cron !== '*/5 * * * *') return;
  const slot = new Date(event.scheduledTime);
  const minute = slot.getUTCHours() * 60 + slot.getUTCMinutes();
  if (minute !== 7 * 60 + 20 && minute !== 20 * 60 + 30) return;
  try {
    const storage = await readAutomaticVideoPilotStorage(bindingEnv(bindings));
    await hostingRpc<boolean>(bindings, 'record_daily_pipeline_check', {
      p_epoch: control.epoch, p_release: control.release, p_slot: slot.toISOString(),
      p_database_bytes: storage.databaseBytes, p_filesystem_bytes: storage.filesystemAvailableBytes,
    });
  } catch {
    console.warn(JSON.stringify({ event: 'daily_pipeline_receipt_unavailable' }));
  }
}

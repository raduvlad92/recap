import { pipelineCheckNames, type PipelineHealth } from '../../../src/lib/pipeline-health';

/** The public and owner endpoints must both return only fixed check names. */
export async function readPipelineHealth(read: () => PromiseLike<unknown>): Promise<PipelineHealth> {
  try {
    const raw = await read();
    if (raw && typeof raw === 'object' && 'status' in raw && 'failingChecks' in raw && Array.isArray(raw.failingChecks)) {
      const observed = raw.failingChecks;
      const checks = pipelineCheckNames.filter(name => observed.includes(name));
      if (checks.length === observed.length && ((checks.length === 0 && raw.status === 'ok') ||
        (checks.length > 0 && raw.status === 'degraded'))) {
        return { status: raw.status, failingChecks: checks };
      }
    }
  } catch {
    // The health endpoint remains available when the receipt lookup fails.
  }
  return { status: 'degraded', failingChecks: ['receipt_unavailable'] };
}

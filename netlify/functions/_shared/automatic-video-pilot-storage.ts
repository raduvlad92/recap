import type { Env } from './security';

function gauge(lines: string[], metric: string, labels: string[]): number | null {
  const matches = lines.flatMap(line => {
    if (!line.startsWith(metric + '{')) return [];
    const end = line.indexOf('}');
    if (end < 0) return [];
    const fields = line.slice(metric.length + 1, end).split(',');
    const sample = line.slice(end + 1).trim().split(/\s+/u)[0];
    return labels.every(label => fields.includes(label)) ? [sample ? Number(sample) : NaN] : [];
  });
  return matches.length === 1 && Number.isSafeInteger(matches[0]) && matches[0] >= 0 ? matches[0] : null;
}

/** Read the Supabase database mount with the existing server-only project key. */
export async function readAutomaticVideoPilotStorage(env: Env, fetcher = fetch) {
  const unavailable = { databaseBytes: null, filesystemAvailableBytes: null };
  const key = env('SUPABASE_SECRET_KEY');
  if (!key || !/^sb_secret_[A-Za-z0-9_-]+$/u.test(key)) return unavailable;
  try {
    const projectUrl = new URL(env('VITE_SUPABASE_URL') ?? '');
    const match = /^([a-z0-9]{20})\.supabase\.co$/u.exec(projectUrl.hostname);
    if (!match || projectUrl.protocol !== 'https:' || projectUrl.port || projectUrl.username || projectUrl.password) return unavailable;
    const response = await fetcher(new URL('/customer/v1/privileged/metrics', projectUrl.origin), {
      headers: { authorization: 'Basic ' + btoa('service_role:' + key) },
      redirect: 'manual',
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return unavailable;
    }
    const lines = (await response.text()).split('\n');
    const project = 'supabase_project_ref="' + match[1] + '"';
    const mount = [project, 'service_type="db"', 'mountpoint="/data"'];
    const available = gauge(lines, 'node_filesystem_avail_bytes', [...mount, 'device_error=""']);
    const deviceError = gauge(lines, 'node_filesystem_device_error', mount);
    const database = gauge(lines, 'pg_database_size_bytes', [project, 'service_type="postgresql"', 'datname="postgres"']);
    return { databaseBytes: database && database > 0 ? database : null, filesystemAvailableBytes: deviceError === 0 ? available : null };
  } catch {
    return unavailable;
  }
}

export async function automaticVideoPilotStorageAllowed(env: Env, fetcher = fetch): Promise<boolean> {
  const { databaseBytes, filesystemAvailableBytes } = await readAutomaticVideoPilotStorage(env, fetcher);
  return databaseBytes !== null && databaseBytes <= 420_000_000
    && filesystemAvailableBytes !== null && filesystemAvailableBytes >= 300_000_000;
}

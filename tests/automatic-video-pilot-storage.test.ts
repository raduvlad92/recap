import { describe, expect, it, vi } from 'vitest';
import { automaticVideoPilotStorageAllowed } from '../netlify/functions/_shared/automatic-video-pilot-storage';

const ref = 'abcdefghijklmnopqrst';
const key = 'sb_secret_test_fixture';
const settings = { VITE_SUPABASE_URL: 'https://' + ref + '.supabase.co', SUPABASE_SECRET_KEY: key };
const database = 'supabase_project_ref="' + ref + '",service_type="postgresql",datname="postgres"';
const mount = 'supabase_project_ref="' + ref + '",service_type="db",mountpoint="/data"';
const metrics = (db = '4.2e8', available = '3e8', error = '0') => [
  'node_filesystem_avail_bytes{' + mount.replace('/data', '/') + ',device_error=""} 9e8',
  'node_filesystem_avail_bytes{' + mount + ',device_error=""} ' + available,
  'node_filesystem_device_error{' + mount + '} ' + error,
  'pg_database_size_bytes{' + database + '} ' + db,
].join('\n');

describe('automatic video pilot storage gate', () => {
  it('accepts the exact byte thresholds using the project database mount', async () => {
    const fetcher = vi.fn(async () => new Response(metrics()));
    expect(await automaticVideoPilotStorageAllowed(name => settings[name as keyof typeof settings], fetcher)).toBe(true);
    expect(fetcher).toHaveBeenCalledWith(
      new URL('/customer/v1/privileged/metrics', settings.VITE_SUPABASE_URL),
      expect.objectContaining({ headers: { authorization: 'Basic ' + btoa('service_role:' + key) }, redirect: 'manual' }),
    );
  });

  it.each([
    metrics('420000001'), metrics('410000000','299999999'), metrics('410000000','400000000','1'),
    metrics('0'), metrics('NaN'), metrics().replace('mountpoint="/data"', 'mountpoint="/"'),
    metrics() + '\nnode_filesystem_avail_bytes{' + mount + ',device_error=""} 4e8',
  ])('refuses nonqualifying or ambiguous metrics', async body => {
    const env = (name: string) => settings[name as keyof typeof settings];
    expect(await automaticVideoPilotStorageAllowed(env, async () => new Response(body))).toBe(false);
  });

  it('refuses a wrong origin and a failed fetch before trusting a sample', async () => {
    const fetcher = vi.fn(async () => new Response(null,{status:503}));
    expect(await automaticVideoPilotStorageAllowed(name => name === 'VITE_SUPABASE_URL'
      ? 'https://other.example.com' : key, fetcher)).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    expect(await automaticVideoPilotStorageAllowed(name => settings[name as keyof typeof settings], fetcher)).toBe(false);
  });
});

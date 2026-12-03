import { afterEach, describe, expect, it, vi } from 'vitest';
import { scheduleJobs } from '../cloudflare/jobs';
import { handleWeb } from '../cloudflare/web';
import { createDailyBriefingsHandler } from '../netlify/functions/_shared/daily-briefing';

const release = 'a'.repeat(40);
const project = 'zlfdqzabsfndifxiqguo';
const origin = 'https://recap.filternode.dev';
const bindings = {
  APP_URL: origin, RELEASE_SHA: release, HOSTING_MODE: 'active' as const, SOURCE_TRANSPORT_VERIFIED: 'true',
  VITE_SUPABASE_URL: 'https://' + project + '.supabase.co', SUPABASE_SECRET_KEY: 'sb_secret_fixture_only',
};
const mount = `supabase_project_ref="${project}",service_type="db",mountpoint="/data"`;
const storageMetrics = [
  `node_filesystem_avail_bytes{${mount},device_error=""} 3e8`,
  `node_filesystem_device_error{${mount}} 0`,
  `pg_database_size_bytes{supabase_project_ref="${project}",service_type="postgresql",datname="postgres"} 4e8`,
].join('\n');

afterEach(() => vi.unstubAllGlobals());

describe('daily pipeline transport', () => {
  it('uses the existing five-minute trigger and samples only database infrastructure at both checkpoints', async () => {
    const requests: string[] = [], receipts: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const address = new URL(url);
      requests.push(address.pathname);
      expect(address.origin).toBe(bindings.VITE_SUPABASE_URL);
      if (address.pathname.endsWith('/read_hosting_runtime')) {
        return Response.json({ owner: 'cloudflare', epoch: 18, paused: false, release, old_host_fenced: true });
      }
      if (address.pathname.endsWith('/metrics')) return new Response(storageMetrics);
      expect(address.pathname).toBe('/rest/v1/rpc/record_daily_pipeline_check');
      receipts.push(JSON.parse(String(init?.body)));
      return Response.json(true);
    }));
    const event = (time: string, cron = '*/5 * * * *') => ({ cron, scheduledTime: Date.parse('2026-12-03T' + time + ':00Z') });
    await scheduleJobs(event('07:15'), bindings);
    await scheduleJobs(event('07:20'), { ...bindings, HOSTING_MODE: 'shadow' });
    await scheduleJobs(event('07:20'), bindings);
    await scheduleJobs(event('20:30', '0 * * * *'), bindings);
    await scheduleJobs(event('20:30'), bindings);
    expect(receipts).toEqual(['07:20','20:30'].map(time => ({ p_epoch: 18, p_release: release,
      p_slot: '2026-12-03T' + time + ':00.000Z', p_database_bytes: 400_000_000, p_filesystem_bytes: 300_000_000 })));
    expect(requests.filter(path => path.endsWith('/metrics'))).toHaveLength(2);
    expect(requests).toHaveLength(8);
  });

  it('uses the same exact evening slot for the receipt and job keys when the timer includes seconds', async () => {
    const servingRelease = '4ae92ec716b2b3ae7fd40dd0ed42ee9fd82a5078';
    const slot = '2026-12-03T20:30:00.000Z';
    const send = vi.fn(async () => {});
    const record = vi.fn((args: { p_slot: string }) => args.p_slot === slot
      ? Response.json(true)
      : Response.json({ code: 'PT400', message: 'Invalid daily pipeline checkpoint' }, { status: 400 }));
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const { pathname } = new URL(url);
      if (pathname.endsWith('/read_hosting_runtime')) {
        return Response.json({ owner: 'cloudflare', epoch: 23, paused: false, release: servingRelease, old_host_fenced: true });
      }
      if (pathname.endsWith('/admit_hosting_work')) return Response.json(true);
      if (pathname.endsWith('/metrics')) return new Response(storageMetrics);
      expect(pathname).toBe('/rest/v1/rpc/record_daily_pipeline_check');
      return record(JSON.parse(String(init?.body)));
    }));

    await scheduleJobs({ cron: '*/5 * * * *', scheduledTime: Date.parse('2026-12-03T20:30:52.900Z') }, {
      ...bindings, RELEASE_SHA: servingRelease, AUTOMATIC_CONTENT_ENABLED: 'true', DAILY_BRIEFING_ENABLED: 'true',
      JOBS: { send },
    });

    expect(send.mock.calls).toEqual(['automatic-content','daily-briefing'].map(kind => [{
      version: 1, kind, epoch: 23, release: servingRelease, key: 'cron:' + kind + ':23:5987766',
    }]));
    expect(record).toHaveBeenCalledExactlyOnceWith({
      p_epoch: 23, p_release: servingRelease, p_slot: slot,
      p_database_bytes: 400_000_000, p_filesystem_bytes: 300_000_000,
    });
  });

  it('keeps health at HTTP 200 and never returns receipts or unrecognized check names', async () => {
    const read = vi.fn()
      .mockImplementationOnce(async () => Response.json({ status: 'degraded', failingChecks: ['rss_archive'], readerId: 'private' }))
      .mockImplementationOnce(async () => Response.json({ status: 'degraded', failingChecks: ['https://private.invalid/'] }))
      .mockImplementationOnce(async () => new Response(null, { status: 503 }));
    vi.stubGlobal('fetch', read);
    const get = () => handleWeb(new Request(origin + '/api/health'), bindings);
    for (const failingChecks of [['rss_archive'], ['receipt_unavailable'], ['receipt_unavailable']]) {
      const response = await get();
      expect(response.status).toBe(200);
      expect((await response.json()).pipeline).toEqual({ status: 'degraded', failingChecks });
    }
  });

  it.each([[true, true], [true, false], [false, true]])('reports only an enrolled owner failure (%s, %s)', async (enrolled, degraded) => {
    const rpc = vi.fn(async (name: string) => ({ error: null, data: name === 'read_owner_daily_briefing_schedule'
      ? enrolled ? { enabled: true } : null
      : name === 'read_daily_pipeline_health' ? { status: degraded ? 'degraded' : 'ok', failingChecks: degraded ? ['daily_recap'] : [] } : null }));
    const db = () => ({ rpc, from(table: string) {
      const result = { error: null, data: table === 'daily_briefings' ? [] : {} };
      const query: any = { then: (resolve: any) => Promise.resolve(result).then(resolve), maybeSingle: async () => result };
      for (const method of ['select', 'eq', 'is', 'order', 'limit']) query[method] = () => query;
      return query;
    } }) as any;
    const handler = createDailyBriefingsHandler({ env: name => name === 'HOSTING_MODE' ? 'active' : undefined, db, verify: async () => 'fixture' });
    const response = await handler(new Request(origin + '/api/daily-briefings'));
    expect(response.status).toBe(200);
    const payload = await response.json();
    if (enrolled && degraded) expect(payload.pipeline).toEqual({ status: 'degraded', failingChecks: ['daily_recap'] });
    else expect(payload).not.toHaveProperty('pipeline');
    expect(rpc.mock.calls.filter(([name]) => name === 'read_daily_pipeline_health')).toHaveLength(enrolled ? 1 : 0);
  });
});

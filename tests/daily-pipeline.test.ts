import { describe, expect, it, vi } from 'vitest';
import { createDailyBriefingsHandler } from '../netlify/functions/_shared/daily-briefing';

const origin = 'https://recap.filternode.dev';

describe('daily pipeline health on the recap page', () => {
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

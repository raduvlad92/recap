import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetPipelineSectionCache } from '../netlify/functions/_shared/health-pipeline';
import { hostRuntime, withHostRuntime } from '../netlify/functions/_shared/host-runtime';
import * as security from '../netlify/functions/_shared/security';
import { runtimeEnv } from '../netlify/functions/_shared/security';
import { handlers, routeName } from '../cloudflare/handlers';
import { handleWeb } from '../cloudflare/web';
import type { Bindings } from '../cloudflare/runtime';

const origin = 'https://recap.filternode.dev';
const release = 'a'.repeat(40);
const bindings = (extra: Partial<Bindings> = {}): Bindings => ({
  APP_URL: origin, RELEASE_SHA: release, HOSTING_MODE: 'active', SOURCE_TRANSPORT_VERIFIED: 'true',
  VITE_SUPABASE_URL: 'https://zlfdqzabsfndifxiqguo.supabase.co', SUPABASE_SECRET_KEY: 'fixture-only-key',
  CONTENT_ANALYSIS_WORKER_SECRET: 'fixture-analysis-worker-secret-32-characters', ...extra,
});
const privateRoutes = Object.keys(handlers).filter(name => !['catalogue', 'source-metadata', 'reminder-events', 'reminder-unsubscribe', 'account-deletion', 'health'].includes(name));

// Any database, identity or provider request fails the test unless a test
// replaces it. The web worker itself must not call the network.
beforeEach(() => vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('Unexpected outbound request'); })));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('Cloudflare web worker', () => {
  it('runs an authenticated API route straight away, without any hosting check', async () => {
    const auth = vi.spyOn(security, 'authenticateProviderSubject').mockResolvedValue('fixture-reader');
    const handler = vi.spyOn(handlers, 'admin').mockResolvedValue(Response.json({ authorized: true }));
    const response = await handleWeb(new Request(origin + '/api/admin?section=access', { headers: { authorization: 'Bearer fixture' } }), bindings());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ authorized: true });
    expect(auth).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([200, 400, 500])('passes a handler HTTP %s response through unchanged', async status => {
    vi.spyOn(security, 'authenticateProviderSubject').mockResolvedValue('fixture-reader');
    vi.spyOn(handlers, 'source-metadata').mockResolvedValue(Response.json({ fixture: true }, { status }));
    const response = await handleWeb(new Request(origin + '/api/source-metadata', { method: 'POST' }), bindings());
    expect(response.status).toBe(status);
    expect(await response.json()).toEqual({ fixture: true });
  });

  it('reports the serving release and a pipeline section from four read-only database requests', async () => {
    resetPipelineSectionCache();
    const requests: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      requests.push((init?.method ?? 'GET') + ' ' + url.pathname);
      const tables: Record<string, unknown[]> = {
        '/rest/v1/pipeline_service_spend': [{ name: 'checker', monthly_budget_usd: '3.0000', month_spend_usd: '1.5' }],
        '/rest/v1/pipeline_channels': [{ last_checked_at: new Date().toISOString(), pipeline_videos: [] }],
      };
      return Response.json(tables[url.pathname] ?? []);
    }));
    const response = await handleWeb(new Request(origin + '/api/health'), bindings());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.hosting).toEqual({ provider: 'cloudflare', mode: 'active', release });
    expect(body.pipeline).toEqual({ status: 'ok', failing: [] });
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(requests.sort()).toEqual([
      'GET /rest/v1/pipeline_channels', 'GET /rest/v1/pipeline_service_spend', 'GET /rest/v1/pipeline_social_runs', 'GET /rest/v1/pipeline_transcripts',
    ]);
    resetPipelineSectionCache();
  });

  it('still reports the serving release when the database cannot be read', async () => {
    resetPipelineSectionCache();
    const response = await handleWeb(new Request(origin + '/api/health'), bindings());
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.hosting.release).toBe(release);
    expect(body.pipeline).toEqual({ status: 'degraded', failing: ['unreadable'] });
    resetPipelineSectionCache();
  });

  it('refuses every private route without a signed-in reader, even with the old worker secret', async () => {
    expect(privateRoutes.length).toBeGreaterThan(8);
    const spies = privateRoutes.map(name => vi.spyOn(handlers, name));
    for (const name of privateRoutes) {
      for (const headers of [{}, { 'x-content-analysis-secret': 'fixture-analysis-worker-secret-32-characters' }] as Record<string, string>[]) {
        const response = await handleWeb(new Request(origin + '/api/' + name, { method: 'POST', headers }), bindings());
        expect(response.status, name).toBe(401);
        expect(response.headers.get('cache-control')).toBe('no-store');
      }
    }
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('lets public routes answer without sign-in', async () => {
    const auth = vi.spyOn(security, 'authenticateProviderSubject');
    for (const name of ['source-metadata', 'reminder-events', 'reminder-unsubscribe', 'account-deletion']) {
      const handler = vi.spyOn(handlers, name).mockResolvedValue(Response.json({ name }));
      const response = await handleWeb(new Request(origin + '/api/' + name, { method: 'POST' }), bindings());
      expect(response.status, name).toBe(200);
      expect(await response.json()).toEqual({ name });
      expect(handler).toHaveBeenCalledTimes(1);
    }
    const catalogue = vi.spyOn(handlers, 'catalogue').mockResolvedValue(new Response('<!doctype html>', { headers: { 'cache-control': 'public, max-age=60' } }));
    const page = await handleWeb(new Request(origin + '/creators/example/'), bindings());
    expect(page.status).toBe(200);
    expect(page.headers.get('cache-control')).toBe('public, max-age=60');
    expect(catalogue).toHaveBeenCalledTimes(1);
    expect((await handleWeb(new Request(origin + '/.netlify/functions/catalogue'), bindings())).status).toBe(404);
    expect(auth).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('returns 404 for retired, unknown and scheduler URLs', async () => {
    for (const path of ['/api/migration-verification', '/api/keyword-learning-worker', '/.netlify/functions/keyword-learning-worker', '/api/no-such-api', '/api/unknown/nested', '/.netlify/functions/social-collection-worker', '/api']) {
      const response = await handleWeb(new Request(origin + path, { method: 'POST' }), bindings());
      expect(response.status, path).toBe(404);
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('applies the per-route rate limit before sign-in or the handler', async () => {
    const auth = vi.spyOn(security, 'authenticateProviderSubject');
    const handler = vi.spyOn(handlers, 'source-metadata');
    const limit = vi.fn(async () => ({ success: false }));
    const response = await handleWeb(new Request(origin + '/api/source-metadata', { method: 'POST', headers: { 'cf-connecting-ip': '192.0.2.1' } }), bindings({ LIMIT_SOURCE_METADATA: { limit } }));
    expect(response.status).toBe(429);
    expect(limit).toHaveBeenCalledWith({ key: expect.stringMatching(/^source-metadata:recap\.filternode\.dev:192\.0\.2\.1:\d+$/) });
    expect(auth).not.toHaveBeenCalled();
    expect(handler).not.toHaveBeenCalled();
  });

  it('serves the app and robots.txt with the security headers', async () => {
    const assets = { fetch: vi.fn(async () => new Response('<!doctype html><title>App</title>')) };
    const app = await handleWeb(new Request(origin + '/admin/'), bindings({ ASSETS: assets }));
    expect(app.status).toBe(200);
    expect(app.headers.get('x-frame-options')).toBe('DENY');
    expect(app.headers.get('x-content-type-options')).toBe('nosniff');
    expect(app.headers.get('x-robots-tag')).toMatch(/noindex/);
    const robots = await handleWeb(new Request(origin + '/robots.txt'), bindings());
    expect(await robots.text()).toContain('Sitemap: https://recap.filternode.dev/sitemap.xml');
    expect(robots.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('keeps concurrent request bindings separate and restores the outer context', async () => {
    const result = await Promise.all(['one', 'two'].map(value => withHostRuntime({ env: () => value }, async () => {
      await new Promise(resolve => setTimeout(resolve, value === 'one' ? 5 : 1)); return runtimeEnv('ANY');
    })));
    expect(result).toEqual(['one', 'two']); expect(hostRuntime()).toBeUndefined();
  });

  it('maps all 16 HTTP handlers and keeps catalogue priority over SPA navigation', () => {
    expect(Object.keys(handlers)).toHaveLength(15);
    for (const name of Object.keys(handlers).filter(name => name !== 'catalogue')) expect(routeName('/api/' + name)).toBe(name);
    expect(routeName('/creators/example/')).toBe('catalogue'); expect(routeName('/sitemap.xml')).toBe('catalogue');
  });
});

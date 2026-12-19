import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Miniflare, convertV4MiniflareOptions } from 'miniflare';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
const release = JSON.parse(readFileSync('.local/cloudflare-build/release.json', 'utf8')).release;
const config = JSON.parse(readFileSync('.local/cloudflare-build/web.json', 'utf8'));
const origin = 'https://recap.filternode.dev';
// Exercise the actual Wrangler-bundled Worker under workerd. No credentials,
// source traffic or live database is available in this harness.
const mf = new Miniflare(convertV4MiniflareOptions({
  modules: true, scriptPath: '.local/cloudflare-build/web/web.js',
  compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
  bindings: config.vars,
  serviceBindings: { ASSETS: async () => new Response('<!doctype html><title>Workspace fixture</title>') },
  outboundService: async () => { throw new Error('Outbound networking is prohibited in the runtime harness'); },
}));
let checks = 0;
try {
  const health = await mf.dispatchFetch(origin + '/api/health');
  assert.equal(health.status, 200); const body = await health.json();
  assert.equal(body.hosting.release, release); assert.equal(body.hosting.provider, 'cloudflare');
  // No database here, so the pipeline section reports it could not read one; the endpoint still answers.
  assert.deepEqual(body.pipeline, { status: 'degraded', failing: ['unreadable'] }); checks++;
  for (const path of ['/api/admin', '/api/keyword-learning', '/api/daily-briefings', '/api/reader-videos']) {
    const response = await mf.dispatchFetch(origin + path);
    assert.equal(response.status, 401, path); assert.equal(response.headers.get('cache-control'), 'no-store'); checks++;
  }
  for (const path of ['/api/unknown', '/api/collect', '/api/nested/path', '/api/migration-verification', '/.netlify/functions/keyword-learning-worker', '/.netlify/functions/social-collection-worker', '/.netlify/functions/hourly-collection']) {
    const response = await mf.dispatchFetch(origin + path);
    assert.equal(response.status, 404, path); assert.match(response.headers.get('content-type'), /json/); checks++;
  }
  const catalogue = await mf.dispatchFetch(origin + '/creators/');
  assert.equal(catalogue.status, 503); assert.match(catalogue.headers.get('content-type'), /html/); assert.equal(catalogue.headers.get('cache-control'), 'no-store'); checks++;
  const redirect = await mf.dispatchFetch(origin + '/creators', { redirect: 'manual' });
  assert.equal(redirect.status, 301); assert.equal(redirect.headers.get('location'), origin + '/creators/'); checks++;
  const app = await mf.dispatchFetch(origin + '/admin/');
  assert.equal(app.status, 200); assert.equal(app.headers.get('x-frame-options'), 'DENY'); assert.match(app.headers.get('x-robots-tag'), /noindex/); checks++;
  const robots = await mf.dispatchFetch(origin + '/robots.txt');
  assert.match(robots.headers.get('x-robots-tag'), /noindex/); assert.equal(robots.headers.get('x-content-type-options'), 'nosniff');
  assert.match(await robots.text(), /Sitemap: https:\/\/recap\.filternode\.dev\/sitemap\.xml/); checks++;
  console.log(JSON.stringify({ runtime: 'workerd', checks, passed: true, outboundNetwork: 'blocked', productionCredentials: false }));
} finally { await mf.dispose(); }
// A signed-in request runs its handler directly. Only ephemeral signing keys
// and fake identity/database replies are used; any other request (including
// the retired hosting-control RPCs) fails the check.
const issuer = 'https://clerk.fixture.invalid';
const { privateKey, publicKey } = await generateKeyPair('RS256');
const jwk = { ...await exportJWK(publicKey), kid: 'runtime-fixture', alg: 'RS256', use: 'sig' };
const sign = subject => new SignJWT({ azp: origin }).setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).setIssuer(issuer).setSubject(subject).setIssuedAt().setExpirationTime('5m').sign(privateKey);
const outbound = [];
const signedIn = new Miniflare(convertV4MiniflareOptions({
  modules: true, scriptPath: '.local/cloudflare-build/web/web.js',
  compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
  bindings: { ...config.vars, HOSTING_MODE: 'active', CLERK_ISSUER_URL: issuer, CLERK_SECRET_KEY: 'fixture-only-clerk-secret', ADMIN_USER_IDS: 'fixture-owner', VITE_SUPABASE_URL: 'https://zlfdqzabsfndifxiqguo.supabase.co', SUPABASE_SECRET_KEY: 'fixture-only-database-secret' },
  outboundService: async request => {
    const url = new URL(request.url); outbound.push(url.pathname);
    if (url.href === issuer + '/.well-known/jwks.json') return Response.json({ keys: [jwk] });
    if (url.origin === 'https://api.clerk.com' && ['/v1/users/fixture-owner', '/v1/users/fixture-reader'].includes(url.pathname)) return Response.json({ id: url.pathname.split('/').at(-1), email_addresses: [], primary_email_address_id: null, banned: false, locked: false });
    if (url.origin === 'https://zlfdqzabsfndifxiqguo.supabase.co' && url.pathname === '/rest/v1/rpc/account_access_allowed') return Response.json(true);
    if (url.origin === 'https://zlfdqzabsfndifxiqguo.supabase.co' && url.pathname === '/rest/v1/rpc/resolve_reader_owners') {
      const identity = await request.json();
      return Response.json([{ provider_subject: identity.p_subjects[0], owner_id: 'fixture-stable-' + identity.p_subjects[0] }]);
    }
    throw new Error('Unexpected outbound request in the signed-in runtime check: ' + url.pathname);
  },
}));
try {
  const headers = { authorization: 'Bearer ' + await sign('fixture-owner'), origin };
  const access = await signedIn.dispatchFetch(origin + '/api/admin?section=access', { headers });
  assert.equal(access.status, 200); assert.deepEqual(await access.json(), { authorized: true }); checks++;
  const method = await signedIn.dispatchFetch(origin + '/api/keyword-learning', { headers });
  assert.equal(method.status, 405); checks++;
  assert.equal((await signedIn.dispatchFetch(origin + '/api/admin?section=access', { headers: { ...headers, origin: 'https://foreign.invalid' } })).status, 403); checks++;
  assert.equal((await signedIn.dispatchFetch(origin + '/api/admin?section=access', { headers: { authorization: 'Bearer ' + await sign('fixture-reader'), origin } })).status, 403); checks++;
  assert.equal((await signedIn.dispatchFetch(origin + '/api/admin')).status, 401); checks++;
  assert(outbound.every(path => !path.includes('hosting')), 'The web worker must not call hosting-control RPCs');
  console.log(JSON.stringify({ runtime: 'workerd', signedInChecks: 5, totalWebChecks: checks, hostingRpcs: 0, liveProviderRequests: 0 }));
} finally { await signedIn.dispose(); }
const source = new Miniflare(convertV4MiniflareOptions({
  modules: true, scriptPath: '.local/cloudflare-build/source-worker/source.js',
  compatibilityDate: config.compatibility_date, compatibilityFlags: config.compatibility_flags,
  bindings: { SOURCE_TRANSPORT_ENABLED: 'false' },
  outboundService: async () => { throw new Error('Source backend networking prohibited'); },
}));
try {
  assert.equal((await source.dispatchFetch('https://source.internal/download', { method: 'POST' })).status, 503);
  console.log(JSON.stringify({ runtime: 'workerd', sourceGatewayDisabled: true, containerStarted: false }));
} finally { await source.dispose(); }

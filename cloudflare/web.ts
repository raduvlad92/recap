import { handlers, limits, routeName } from './handlers';
import { runWithBindings, type Bindings } from './runtime';
import { authenticateProviderSubject, errorResponse, json, runtimeEnv } from '../netlify/functions/_shared/security';

const staticHeaders: Record<string, string> = {
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY', 'x-robots-tag': 'noindex, nofollow',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};
// Routes that answer without a signed-in reader. Each of these handlers checks
// its own token or serves only public data.
const publicRoutes = new Set(['catalogue', 'source-metadata', 'reminder-events', 'reminder-unsubscribe', 'account-deletion']);
type Limiter = { limit(options: { key: string }): Promise<{ success: boolean }> };

export function secureResponse(response: Response, app = false): Response {
  const result = new Response(response.body, response);
  for (const [key, value] of Object.entries(staticHeaders)) if (!result.headers.has(key)) result.headers.set(key, value);
  if (app) result.headers.set('cache-control', 'no-store');
  return result;
}
export async function handleWeb(request: Request, bindings: Bindings): Promise<Response> {
  return runWithBindings(bindings, async () => {
    try {
      const url = new URL(request.url), name = routeName(url.pathname);
      if (url.pathname === '/robots.txt') return secureResponse(new Response('User-agent: *\nDisallow: /\nAllow: /creators\nAllow: /catalogue.css\nAllow: /fonts/\nAllow: /favicon.svg\nSitemap: ' + bindings.APP_URL + '/sitemap.xml\n', { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=300' } }));
      if (name) {
        const handler = handlers[name];
        if (!handler) return secureResponse(json({ error: { code: 'not_found' } }, 404), true);
        // The deploy workflow reads hosting.release to find the serving commit.
        if (name === 'health' && request.method === 'GET') {
          const original = await (await handler(request)).json();
          return secureResponse(json({ ...original, hosting: { provider: 'cloudflare', mode: bindings.HOSTING_MODE, release: bindings.RELEASE_SHA } }), true);
        }
        const limiter = bindings['LIMIT_' + name.replace(/-/g, '_').toUpperCase()] as Limiter | undefined;
        if (limiter && limits[name]) {
          // The native limiter supplies an additional approximate per-location
          // ceiling. Database admission, not this limiter, controls spending.
          const ip = request.headers.get('cf-connecting-ip') || 'unknown';
          const bucket = Math.floor(Date.now() / 60000);
          const limit = await limiter.limit({ key: name + ':' + url.hostname + ':' + ip + ':' + bucket });
          if (!limit.success) return secureResponse(json({ error: { code: 'rate_limited' } }, 429), true);
        }
        // Catalogue routing depends on its original path rather than its alias.
        if (name === 'catalogue' && url.pathname.startsWith('/.netlify/')) return secureResponse(json({ error: { code: 'not_found' } }, 404), true);
        if (!publicRoutes.has(name)) await authenticateProviderSubject(request, runtimeEnv);
        return secureResponse(await handler(request), name !== 'catalogue');
      }
      if (url.pathname === '/api' || url.pathname.startsWith('/api/') || url.pathname.startsWith('/.netlify/')) return secureResponse(json({ error: { code: 'not_found' } }, 404), true);
      if (!bindings.ASSETS) return secureResponse(json({ error: { code: 'assets_unconfigured' } }, 503), true);
      return secureResponse(await bindings.ASSETS.fetch(request));
    } catch (error) { return secureResponse(errorResponse(error), true); }
  });
}
export default { fetch: handleWeb };

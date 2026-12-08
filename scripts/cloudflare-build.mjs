import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { build } from 'esbuild';
import { assetManifest, fileHash } from './cloudflare-artifacts.mjs';
import { validateActivePublicConfig } from './cloudflare-public-config.mjs';
const root = fileURLToPath(new URL('../', import.meta.url));
const mode = process.env.HOSTING_BUILD_MODE || 'shadow';
const release = process.env.RELEASE_SHA || execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
if (!['shadow', 'active'].includes(mode) || !/^[a-f0-9]{40}$/.test(release)) throw new Error('Invalid release configuration');
const env = { ...process.env };
const publicConfig = mode === 'active' ? validateActivePublicConfig(env, JSON.parse(readFileSync(root + 'cloudflare/verified-public-config.json', 'utf8'))) : null;
// Vite reads .env.local too. Explicit empty values prevent an isolated preview
// from signing readers into the production database through direct browser RPC.
if (mode === 'shadow') for (const key of ['VITE_CLERK_PUBLISHABLE_KEY', 'VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY']) env[key] = '';
execFileSync('npx', ['vite', 'build', '--config', 'vite.cloudflare.config.ts'], { cwd: root, env, stdio: 'inherit' });
writeFileSync(root + 'dist-cloudflare/_headers', '/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: no-referrer\n  X-Frame-Options: DENY\n  X-Robots-Tag: noindex, nofollow\n  Permissions-Policy: camera=(), microphone=(), geolocation=()\n');
mkdirSync(root + '.local/cloudflare-build', { recursive: true });
mkdirSync(root + '.local/cloudflare-build/source-container', { recursive: true });
await build({ entryPoints: [root + 'containers/source-server.ts'], bundle: true, platform: 'node', target: 'node22', format: 'esm', outfile: root + '.local/cloudflare-build/source-container/server.mjs' });
copyFileSync(root + 'containers/Dockerfile', root + '.local/cloudflare-build/source-container/Dockerfile');
await build({ entryPoints: [root + 'cloudflare/source-container.ts'], bundle: true, platform: 'browser', format: 'esm', target: 'es2022', external: ['cloudflare:workers'], outfile: root + '.local/cloudflare-build/source-worker/source.js' });
const sourceConfig = JSON.parse(readFileSync(root + 'cloudflare/wrangler.source.jsonc', 'utf8'));
sourceConfig.main = root + '.local/cloudflare-build/source-worker/source.js';
sourceConfig.containers[0].image = root + '.local/cloudflare-build/source-container/Dockerfile';
sourceConfig.vars.RELEASE_SHA = release;
writeFileSync(root + '.local/cloudflare-build/source.json', JSON.stringify(sourceConfig, null, 2));
// The web worker is the only worker this repository deploys. The source
// worker is built here so the runtime check can exercise it.
const config = JSON.parse(readFileSync(root + 'cloudflare/wrangler.web.jsonc', 'utf8'));
config.main = root + 'cloudflare/web.ts';
config.assets.directory = root + 'dist-cloudflare';
config.vars.RELEASE_SHA = release;
writeFileSync(root + '.local/cloudflare-build/web.json', JSON.stringify(config, null, 2));
execFileSync('npx', ['wrangler', 'deploy', '--dry-run', '--config', root + '.local/cloudflare-build/web.json', '--outdir', root + '.local/cloudflare-build/web'], { cwd: root, stdio: 'inherit' });
const hashes = { web: fileHash(root + '.local/cloudflare-build/web/web.js'), sourceWorker: fileHash(root + '.local/cloudflare-build/source-worker/source.js') };
hashes.sourceContainer = createHash('sha256').update(readFileSync(root + '.local/cloudflare-build/source-container/server.mjs')).update(readFileSync(root + '.local/cloudflare-build/source-container/Dockerfile')).digest('hex');
const configs = { web: fileHash(root + '.local/cloudflare-build/web.json'), source: fileHash(root + '.local/cloudflare-build/source.json') };
writeFileSync(root + '.local/cloudflare-build/release.json', JSON.stringify({ release, mode, appUrl: 'https://recap.filternode.dev', publicConfig, hashes, configs, assets: assetManifest(root + 'dist-cloudflare') }, null, 2) + '\n');

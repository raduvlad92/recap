// Deploys the website worker (therecap-web) from the artifact the verify job
// built and tested. Run by the deploy job of cloudflare-duplicate.yml on every
// push to main.
//
// It keeps the live worker's plain-text settings and changes only RELEASE_SHA
// and HOSTING_MODE. Secrets stay on the worker between deploys, so this script
// never reads, passes or prints them.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { assetManifest, fileHash } from './cloudflare-artifacts.mjs';

const origin = 'https://recap.filternode.dev';
const script = 'therecap-web';

/** Checks that the downloaded artifact is the one built for this commit. */
export function checkedWebArtifact(root, { sha, head }) {
  const build = join(root, '.local/cloudflare-build');
  const artifact = JSON.parse(readFileSync(join(build, 'release.json'), 'utf8'));
  if (!/^[a-f0-9]{40}$/.test(sha || '') || artifact.release !== sha || head !== sha) throw new Error('The built artifact is not for this commit.');
  // A guest-only (shadow) build has no sign-in settings, so readers could not sign in.
  if (artifact.mode !== 'active') throw new Error('Only an active build can be deployed; check the HOSTING_TARGET repository variable.');
  if (fileHash(join(build, 'web/web.js')) !== artifact.hashes?.web) throw new Error('web.js differs from the tested build.');
  if (fileHash(join(build, 'web.json')) !== artifact.configs?.web) throw new Error('The web configuration differs from the tested build.');
  if (JSON.stringify(assetManifest(join(root, 'dist-cloudflare'))) !== JSON.stringify(artifact.assets)) throw new Error('The website files differ from the tested build.');
  return artifact;
}

/** The live plain-text (and JSON) settings, with only the release fields replaced. */
export function deployVars(bindings, release) {
  const vars = {};
  for (const binding of bindings) {
    if (binding.type === 'plain_text') vars[binding.name] = binding.text;
    else if (binding.type === 'json') vars[binding.name] = binding.json;
  }
  // An empty or partial read would wipe the live settings; refuse instead.
  if (vars.APP_URL !== origin) throw new Error('The live worker settings could not be read.');
  return { ...vars, RELEASE_SHA: release, HOSTING_MODE: 'active' };
}

/** Wrangler lists every setting with its value; keep those values out of the log. */
export const withoutSettingValues = output => output.split('\n').filter(line => !/\benv\.[A-Za-z0-9_]+/.test(line)).join('\n');

async function liveBindings({ account, token }) {
  const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts/${script}/settings`, {
    headers: { authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(20_000),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data?.success || !Array.isArray(data.result?.bindings)) throw new Error(`Reading the live worker settings failed (HTTP ${response.status}).`);
  return data.result.bindings;
}

/** One short read of /api/health, retried briefly while the new version spreads. */
async function servingRelease(expected) {
  let seen = null;
  for (const delay of [0, 2_000, 5_000, 10_000, 15_000]) {
    await new Promise(resolve => setTimeout(resolve, delay));
    try {
      const response = await fetch(origin + '/api/health', { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15_000) });
      const release = (await response.json())?.hosting?.release;
      if (response.ok && typeof release === 'string') seen = release;
      if (seen === expected) return seen;
    } catch { /* Try again. */ }
  }
  return seen;
}

async function main() {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const { GITHUB_SHA: sha, CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account } = process.env;
  if (!token || !/^[a-f0-9]{32}$/.test(account || '')) throw new Error('CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID are required.');
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const artifact = checkedWebArtifact(root, { sha, head });

  const config = JSON.parse(readFileSync(join(root, '.local/cloudflare-build/web.json'), 'utf8'));
  config.main = join(root, '.local/cloudflare-build/web/web.js');
  config.assets.directory = join(root, 'dist-cloudflare');
  config.vars = deployVars(await liveBindings({ account, token }), artifact.release);
  const file = join(root, '.local/cloudflare-build/web.deploy.json');
  writeFileSync(file, JSON.stringify(config, null, 2), { mode: 0o600 });

  try {
    const output = execFileSync('npx', ['wrangler', 'deploy', '--no-bundle', '--config', file], {
      cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account, WRANGLER_SEND_METRICS: 'false' },
    });
    console.log(withoutSettingValues(output));
  } catch (error) {
    console.error(withoutSettingValues(String(error.stdout || '') + '\n' + String(error.stderr || '')));
    throw new Error('wrangler deploy failed.');
  }

  const serving = await servingRelease(artifact.release);
  if (serving !== artifact.release) throw new Error(`Deployed, but the site reports release ${serving ?? 'unknown'} instead of ${artifact.release}.`);
  console.log(JSON.stringify({ event: 'web_deployed', release: artifact.release }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => { console.error('::error::' + (error instanceof Error ? error.message : 'Deploy failed.')); process.exitCode = 1; });
}

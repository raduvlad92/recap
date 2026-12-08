import { afterEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assetManifest, fileHash } from '../scripts/cloudflare-artifacts.mjs';
import { checkedWebArtifact, deployVars, withoutSettingValues } from '../scripts/deploy-web.mjs';

const sha = 'a'.repeat(40);
let root;
afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }); root = undefined; });

function artifact(mode = 'active') {
  if (root) rmSync(root, { recursive: true, force: true });
  root = mkdtempSync(join(tmpdir(), 'recap-deploy-web-'));
  const build = join(root, '.local/cloudflare-build');
  mkdirSync(join(build, 'web'), { recursive: true });
  mkdirSync(join(root, 'dist-cloudflare'));
  writeFileSync(join(build, 'web/web.js'), 'export default {}');
  writeFileSync(join(build, 'web.json'), '{"name":"therecap-web"}');
  writeFileSync(join(root, 'dist-cloudflare/index.html'), '<!doctype html>');
  writeFileSync(join(build, 'release.json'), JSON.stringify({
    release: sha, mode, hashes: { web: fileHash(join(build, 'web/web.js')) },
    configs: { web: fileHash(join(build, 'web.json')) }, assets: assetManifest(join(root, 'dist-cloudflare')),
  }));
}

describe('website deploy', () => {
  it('accepts the tested artifact for this commit', () => {
    artifact();
    expect(checkedWebArtifact(root, { sha, head: sha }).release).toBe(sha);
  });

  it('refuses another commit, a guest-only build or changed files', () => {
    artifact();
    expect(() => checkedWebArtifact(root, { sha: 'b'.repeat(40), head: 'b'.repeat(40) })).toThrow('not for this commit');
    expect(() => checkedWebArtifact(root, { sha, head: 'b'.repeat(40) })).toThrow('not for this commit');
    for (const [file, message] of [['.local/cloudflare-build/web/web.js', 'web.js'], ['.local/cloudflare-build/web.json', 'configuration'], ['dist-cloudflare/index.html', 'website files']]) {
      artifact();
      writeFileSync(join(root, file), 'changed');
      expect(() => checkedWebArtifact(root, { sha, head: sha })).toThrow(message);
    }
    artifact('shadow');
    expect(() => checkedWebArtifact(root, { sha, head: sha })).toThrow('active build');
  });

  it('keeps every live setting and changes only the release fields', () => {
    const live = [
      { type: 'plain_text', name: 'APP_URL', text: 'https://recap.filternode.dev' },
      { type: 'plain_text', name: 'SOURCE_TRANSPORT_VERIFIED', text: 'true' },
      { type: 'plain_text', name: 'DAILY_BRIEFING_ENABLED', text: 'true' },
      { type: 'plain_text', name: 'RELEASE_SHA', text: 'b'.repeat(40) },
      { type: 'plain_text', name: 'HOSTING_MODE', text: 'shadow' },
      { type: 'json', name: 'LIMITS', json: { sources: 50 } },
      { type: 'secret_text', name: 'SUPABASE_SECRET_KEY' },
      { type: 'service', name: 'SOURCE_DOWNLOADER', service: 'therecap-source' },
    ];
    expect(deployVars(live, sha)).toEqual({
      APP_URL: 'https://recap.filternode.dev', SOURCE_TRANSPORT_VERIFIED: 'true', DAILY_BRIEFING_ENABLED: 'true',
      LIMITS: { sources: 50 }, RELEASE_SHA: sha, HOSTING_MODE: 'active',
    });
  });

  it('refuses to deploy when the live settings are missing', () => {
    expect(() => deployVars([], sha)).toThrow('could not be read');
    expect(() => deployVars([{ type: 'secret_text', name: 'APP_URL' }], sha)).toThrow('could not be read');
  });

  it('keeps setting values out of the deploy log', () => {
    const output = 'Uploaded therecap-web\nenv.ADMIN_USER_IDS ("private")    Environment Variable\nCurrent Version ID: 1234';
    expect(withoutSettingValues(output)).toBe('Uploaded therecap-web\nCurrent Version ID: 1234');
  });
});

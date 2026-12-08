import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { journaledMigration } from '../scripts/cloudflare-release-migrations.mjs';
import { verifyReviewedApifyBuild } from '../scripts/verify-reviewed-apify-build.mjs';

const migration = '20261125103322_fixture.sql';
const sql = "begin;\ndo $$ begin perform '$&'; end; $$;\ncommit;\n";
const digest = value => createHash('sha256').update(value).digest('hex');
const temporary = [];
const temp = () => {
  const root = mkdtempSync(join(tmpdir(), 'recap-release-guard-'));
  temporary.push(root);
  return root;
};
afterEach(() => {
  for (const root of temporary.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('release migrations', () => {
  it('retains dollar quoting and JavaScript replacement metacharacters in the journal', () => {
    const rendered = journaledMigration(migration, sql, digest(sql));
    expect(rendered.split('$reviewed_recapsql$')[1]).toBe(sql);
    expect(rendered).toContain("do $$ begin perform '$&'; end; $$;");
    expect(() => journaledMigration(migration, sql, digest('unexpected'))).toThrow('release_migration_source_unverified');
  });
});

it('reads Apify metadata only with the explicitly selected approved credential', async () => {
  const authorityFile = join(temp(), 'approved.json');
  writeFileSync(authorityFile, JSON.stringify({ APIFY_API_TOKEN:'approved-fixture' }));
  const price = { startedAt:'2026-11-25T00:00:00.000Z' };
  const reviewed = { buildId:'testBuild', buildNumber:'0.0.340', actorId:'testActor', pricingSha256:digest(JSON.stringify(price)) };
  const fetcher = async (input, init) => {
    expect(init.headers.authorization).toBe('Bearer approved-fixture');
    return Response.json({ data:new URL(input).pathname.includes('/actor-builds/') ?
      { id:'testBuild', buildNumber:'0.0.340', status:'SUCCEEDED', actId:'testActor' } :
      { id:'testActor', taggedBuilds:{ latest:{ buildId:'newerBuild', buildNumber:'0.0.342' } }, pricingInfos:[price] } });
  };
  await expect(verifyReviewedApifyBuild({ authorityFile, reviewed, fetcher, at:Date.parse('2026-11-25T12:00:00Z') }))
    .resolves.toMatchObject({ buildNumber:'0.0.340', pricingVerified:true });
  await expect(verifyReviewedApifyBuild({ authorityFile, reviewed: { ...reviewed, buildNumber:'0.0.342' }, fetcher }))
    .rejects.toThrow('Reviewed Apify build identity changed');
  await expect(verifyReviewedApifyBuild({ reviewed, fetcher })).rejects.toThrow('Approved Apify authority file required');
});

it('rejects the archived preparation credential before parsing it or contacting Apify', async () => {
  const authorityFile = join(temp(), 'prepared-runtime-secrets.json');
  writeFileSync(authorityFile, 'intentionally invalid JSON');
  await expect(verifyReviewedApifyBuild({ authorityFile, fetcher: async () => { throw new Error('unexpected provider contact'); } }))
    .rejects.toThrow('Preparation credentials are not approved for Apify');
});

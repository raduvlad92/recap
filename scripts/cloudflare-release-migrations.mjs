import { createHash } from 'node:crypto';

// Wraps a reviewed migration so applying it also records it in Supabase's
// migration journal. Used by prepare-reviewed-release-migration.mjs and the
// PostgreSQL fixture tests.
class ReleaseError extends Error { constructor(code) { super(code); this.code = code; } }
const filename = /^(\d{14})_([a-z0-9_]+)\.sql$/;
const digest = value => createHash('sha256').update(value).digest('hex');

export function migrationIdentity(file, source) {
  const parsed = filename.exec(file);
  if (!parsed) throw new ReleaseError('release_migration_filename_invalid');
  return { version: parsed[1], name: parsed[2], sha256: digest(source) };
}

export function journaledMigration(file, source, expectedHash) {
  const { version, name, sha256 } = migrationIdentity(file, source);
  const delimiter = '$reviewed_recapsql$';
  if (sha256 !== expectedHash || source.includes(delimiter) ||
      (source.match(/^begin;$/gmi) ?? []).length !== 1 || (source.match(/^commit;$/gmi) ?? []).length !== 1 ||
      !/\ncommit;\s*$/i.test(source)) throw new ReleaseError('release_migration_source_unverified');
  return source.replace(/^begin;$/mi, () => `begin;
set local lock_timeout='5s';
set local statement_timeout='55s';
select pg_advisory_xact_lock(20261125,38);
`).replace(/\ncommit;\s*$/i, () => `
insert into supabase_migrations.schema_migrations(version,name,statements)
values ('${version}','${name}',array[${delimiter}${source}${delimiter}]);
commit;
`);
}

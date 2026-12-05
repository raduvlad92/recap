// Print a migration with its journal row inserted just before its final
// "commit;", so the migration and its record succeed or fail together.
// Usage: node pipeline/db/with-journal.mjs <migration.sql>
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';

const file = process.argv[2];
if (!file) throw new Error('Usage: node with-journal.mjs <migration.sql>');
const sql = readFileSync(file, 'utf8');
const name = basename(file, '.sql');
if (!/^[0-9]{4}_[a-z0-9_]+$/.test(name)) throw new Error(`Bad migration name: ${name}`);
const sha = createHash('sha256').update(sql).digest('hex');
const end = sql.lastIndexOf('\ncommit;');
if (end < 0 || sql.slice(end + '\ncommit;'.length).trim() !== '') throw new Error(`${name} must end with a bare "commit;" line`);
process.stdout.write(sql.slice(0, end)
  + `\ninsert into public.pipeline_schema_migrations (name, sha256) values ('${name}', '${sha}');`
  + sql.slice(end));

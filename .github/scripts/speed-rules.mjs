#!/usr/bin/env node
// Speed rules (founder decision, 5 December 2026; see AGENTS.md).
// The founder asked that the project never become slow again. This check keeps
// the shared records short, stops paperwork-only pull requests from growing
// large, and keeps the old pipeline's collection code frozen.
// Do not weaken or remove it unless the founder asks in writing.
//
// Usage: node .github/scripts/speed-rules.mjs
//   BASE_SHA   base commit of a pull request (optional; without it only the
//              file checks run)
//   PR_LABELS  comma-separated pull request labels (optional)
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

// [file, max lines, max bytes]
const SIZE_LIMITS = [
  ['AGENTS.md', 110, 12_000],
  ['STATUS.md', 50, 7_000],
  ['PLAN.md', 60, 6_000],
  ['docs/v0/MORNING.md', 30, 4_000],
  ['docs/pipeline/DESIGN.md', 160, 16_000],
];
const GUARDS = ['.github/scripts/speed-rules.mjs', '.github/workflows/speed-rules.yml', 'pipeline/test/speed-contract.test.ts'];
const NO_RETIRED_PROCESS = ['STATUS.md', 'PLAN.md', 'docs/v0/MORNING.md'];
const RETIRED_PROCESS = /release train|quiet main|merge freeze|proof wave|observation window|72[- ]hour (clock|observation|window)/i;
const DOCS_ONLY_MAX_ADDED_LINES = 250; // label `docs-ok` allows more
const FROZEN_PATHS = [/^actors\//, /^containers\//, /^cloudflare\/jobs\.ts$/, /^supabase\/migrations\//]; // label `old-pipeline-ok`

const problems = [];
const labels = new Set((process.env.PR_LABELS ?? '').split(',').map(label => label.trim()).filter(Boolean));

for (const file of GUARDS) {
  if (!existsSync(file)) problems.push(`${file} is missing. The speed guards stay unless the founder asks in writing.`);
}

for (const [file, maxLines, maxBytes] of SIZE_LIMITS) {
  if (!existsSync(file)) {
    problems.push(`${file} is missing.`);
    continue;
  }
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n').length;
  const bytes = Buffer.byteLength(text);
  if (lines > maxLines || bytes > maxBytes) {
    problems.push(`${file} has ${lines} lines and ${bytes} bytes (limit ${maxLines} lines, ${maxBytes} bytes). Replace outdated text instead of appending.`);
  }
}

for (const file of NO_RETIRED_PROCESS) {
  if (!existsSync(file)) continue;
  readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
    const match = RETIRED_PROCESS.exec(line);
    if (match) problems.push(`${file}:${index + 1} brings back "${match[0]}", which the founder retired on 5 December 2026.`);
  });
}

const base = process.env.BASE_SHA?.trim();
if (base) {
  const changes = execFileSync('git', ['diff', '--numstat', '--no-renames', `${base}...HEAD`], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)
    .map(line => {
      const [added, , ...path] = line.split('\t');
      return { path: path.join('\t'), added: added === '-' ? 0 : Number(added) };
    });

  const isDoc = path => /\.(md|mdx|txt)$/i.test(path) || path.startsWith('docs/');
  const added = changes.reduce((sum, change) => sum + change.added, 0);
  if (changes.length > 0 && changes.every(change => isDoc(change.path)) && added > DOCS_ONLY_MAX_ADDED_LINES && !labels.has('docs-ok')) {
    problems.push(`This pull request only changes documents and adds ${added} lines (limit ${DOCS_ONLY_MAX_ADDED_LINES}). Keep records short, or add the label docs-ok if the founder asked for this document.`);
  }

  const frozen = changes.map(change => change.path).filter(path => FROZEN_PATHS.some(pattern => pattern.test(path)));
  if (frozen.length > 0 && !labels.has('old-pipeline-ok')) {
    problems.push(`The old pipeline is frozen (AGENTS.md). Changed: ${frozen.join(', ')}. Build in pipeline/ instead, or add the label old-pipeline-ok for a security fix, data-loss fix or retirement.`);
  }
}

if (problems.length > 0) {
  for (const problem of problems) console.log(`::error::${problem}`);
  console.log(`Speed rules: ${problems.length} problem(s). See AGENTS.md, "Speed rules".`);
  process.exit(1);
}
console.log('Speed rules: OK');

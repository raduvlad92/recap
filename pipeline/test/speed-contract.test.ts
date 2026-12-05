import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Speed contract (founder decision, 5 December 2026; see AGENTS.md).
// These tests fail when a change would make the pipeline slow again: feeds read
// once a day instead of every few minutes, a service that waits for a timer
// instead of reacting to its queue, or services that depend on each other's
// code. Do not weaken them unless the founder asks in writing.

const pipelineRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const servicesRoot = join(pipelineRoot, 'services');
const QUEUE_FED = ['transcripts', 'takeaways', 'keywords', 'checker'] as const;

type Wrangler = {
  triggers?: { crons?: string[] };
  queues?: {
    consumers?: { queue: string; max_batch_timeout?: number }[];
    producers?: { queue: string }[];
  };
};

function stripJsonc(text: string): string {
  let out = '';
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const next = text[i + 1];
    if (inString) {
      out += c;
      if (c === '\\') out += text[++i] ?? '';
      else if (c === '"') inString = false;
    } else if (c === '"') {
      inString = true;
      out += c;
    } else if (c === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
    } else {
      out += c;
    }
  }
  return out.replace(/,(\s*[}\]])/g, '$1');
}

function wrangler(service: string): Wrangler {
  return JSON.parse(stripJsonc(readFileSync(join(servicesRoot, service, 'wrangler.jsonc'), 'utf8'))) as Wrangler;
}

/** Longest gap between runs, in minutes, for a five-field cron expression. */
function cronGapMinutes(expression: string): number {
  const [minute = '*', hour = '*'] = expression.trim().split(/\s+/);
  if (hour !== '*') return /^\*\/\d+$/.test(hour) ? Number(hour.slice(2)) * 60 : 24 * 60;
  if (minute === '*') return 1;
  if (/^\*\/\d+$/.test(minute)) return Number(minute.slice(2));
  return 60;
}

function shortestGap(service: string): number {
  const crons = wrangler(service).triggers?.crons ?? [];
  return crons.length === 0 ? Infinity : Math.min(...crons.map(cronGapMinutes));
}

function sourceFiles(dir: string): string[] {
  return (readdirSync(dir) as string[]).flatMap((name: string) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : sourceFiles(path);
    return /\.(ts|mts|js|mjs)$/.test(name) ? [path] : [];
  });
}

describe('speed contract', () => {
  it('discovery reads the feeds at least every 30 minutes', () => {
    expect(shortestGap('discovery')).toBeLessThanOrEqual(30);
  });

  it('every queue-fed service also sweeps at least every 15 minutes', () => {
    for (const service of QUEUE_FED) expect(shortestGap(service), service).toBeLessThanOrEqual(15);
  });

  it('work moves on queues within a minute instead of waiting for a timer', () => {
    for (const service of QUEUE_FED) {
      const consumers = wrangler(service).queues?.consumers ?? [];
      expect(consumers.length, service).toBeGreaterThan(0);
      for (const consumer of consumers) expect(consumer.max_batch_timeout ?? 5, service).toBeLessThanOrEqual(60);
    }
  });

  it('each step hands work to the next one directly', () => {
    const produces = (service: string) => (wrangler(service).queues?.producers ?? []).map(p => p.queue);
    expect(produces('discovery')).toContain('pipeline-transcripts');
    expect(produces('transcripts')).toEqual(expect.arrayContaining(['pipeline-takeaways', 'pipeline-keywords']));
    expect(produces('takeaways')).toContain('pipeline-checker');
    expect(produces('keywords')).toContain('pipeline-checker');
  });

  it('services never import each other, so each can be replaced on its own', () => {
    const services = (readdirSync(servicesRoot) as string[]).filter((name: string) => statSync(join(servicesRoot, name)).isDirectory());
    for (const service of services) {
      for (const file of sourceFiles(join(servicesRoot, service))) {
        for (const [, specifier = ''] of readFileSync(file, 'utf8').matchAll(/(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)) {
          if (!specifier.startsWith('.')) continue;
          const target = relative(servicesRoot, resolve(dirname(file), specifier));
          const owner = target.split(sep)[0];
          const crossesService = !target.startsWith('..') && owner !== service;
          expect(crossesService, `${relative(pipelineRoot, file)} imports ${specifier}`).toBe(false);
        }
      }
    }
  });

  it('analysis runs several videos at once by default', () => {
    const source = readFileSync(join(pipelineRoot, 'shared', 'analysis.ts'), 'utf8');
    const match = /options\.concurrency \?\? (\d+)/.exec(source);
    expect(match, 'runJobs default concurrency').not.toBeNull();
    expect(Number(match![1])).toBeGreaterThanOrEqual(2);
  });
});

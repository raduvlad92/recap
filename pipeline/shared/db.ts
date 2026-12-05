import type { BaseEnv } from './types';

export type Fetcher = typeof fetch;

export class DbError extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = 'DbError'; }
}

export interface DbOptions { timeoutMs?: number; fetcher?: Fetcher }

/** Minimal PostgREST client for the service role. Requests time out and
 * never follow redirects; errors carry the status and a short server reason. */
export class Db {
  private readonly base: string;
  constructor(url: string, private readonly key: string, private readonly options: DbOptions = {}) {
    const clean = (url || '').replace(/\/+$/, '');
    if (!/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(clean)) throw new Error('SUPABASE_URL must be the project API URL');
    if (!key) throw new Error('SUPABASE_SECRET_KEY is missing');
    this.base = clean + '/rest/v1/';
  }

  private async request<T>(method: string, path: string, body?: unknown, prefer?: string): Promise<T> {
    const response = await (this.options.fetcher ?? fetch)(this.base + path, {
      method,
      redirect: 'manual',
      headers: {
        apikey: this.key,
        authorization: 'Bearer ' + this.key,
        'content-type': 'application/json',
        ...(prefer ? { prefer } : {}),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(this.options.timeoutMs ?? 15_000),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new DbError(response.status, `${method} ${path.split('?')[0]} failed with HTTP ${response.status}: ${text.slice(0, 300)}`);
    }
    return (text ? JSON.parse(text) : null) as T;
  }

  select<T>(table: string, query: string): Promise<T[]> {
    return this.request<T[]>('GET', `${table}?${query}`);
  }

  /** Insert rows. With ignoreDuplicates, only newly inserted rows are returned. */
  insert<T>(table: string, rows: unknown[], options: { onConflict?: string; ignoreDuplicates?: boolean; merge?: boolean } = {}): Promise<T[]> {
    if (!rows.length) return Promise.resolve([]);
    const query = options.onConflict ? `?on_conflict=${options.onConflict}` : '';
    const resolution = options.ignoreDuplicates ? 'resolution=ignore-duplicates,' : options.merge ? 'resolution=merge-duplicates,' : '';
    return this.request<T[]>('POST', table + query, rows, resolution + 'return=representation');
  }

  update<T>(table: string, filter: string, patch: Record<string, unknown>): Promise<T[]> {
    if (!filter) throw new Error('Refusing an unfiltered update');
    return this.request<T[]>('PATCH', `${table}?${filter}`, patch, 'return=representation');
  }

  /** Delete matching rows and return them. A filter is mandatory. */
  delete<T>(table: string, filter: string): Promise<T[]> {
    if (!filter) throw new Error('Refusing an unfiltered delete');
    return this.request<T[]>('DELETE', `${table}?${filter}`, undefined, 'return=representation');
  }

  rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
    return this.request<T>('POST', `rpc/${fn}`, args);
  }
}

export const dbFromEnv = (env: BaseEnv, options?: DbOptions): Db => new Db(env.SUPABASE_URL, env.SUPABASE_SECRET_KEY, options);

/** `column=eq.value`, URL-encoded. */
export const eq = (column: string, value: string | number | boolean): string => `${column}=eq.${encodeURIComponent(String(value))}`;

/** `column=in.(a,b)` for simple identifiers only. */
export function inList(column: string, values: readonly string[]): string {
  for (const value of values) if (!/^[A-Za-z0-9_.:-]{1,120}$/.test(value)) throw new Error('Unsafe filter value');
  return `${column}=in.(${values.join(',')})`;
}

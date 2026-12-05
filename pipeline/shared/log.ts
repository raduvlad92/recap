/** One JSON line per event, visible in Cloudflare Workers logs. Never log secrets or transcript text. */
export function log(service: string, event: string, fields: Record<string, unknown> = {}): void {
  console.log(JSON.stringify({ service, event, ...fields }));
}

export function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}

/** Run tasks with at most `limit` in flight; results keep input order. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, task: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index]!, index);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return results;
}

/** 00:10 UTC on the first day of the next month: when a spent monthly budget renews. */
export function nextMonthStartIso(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 10)).toISOString();
}

/** Retry delay for attempt n (1-based): 1 h, 6 h, 24 h, then 24 h. */
export function backoffMs(attempt: number): number {
  return [60, 360, 1440][Math.min(Math.max(attempt, 1), 3) - 1]! * 60_000;
}

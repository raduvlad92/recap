import { eq, type Db } from './db';
import type { ServiceName } from './types';

/** One row of pipeline_services: the service's switch, budget and settings. */
export interface ServiceRow {
  name: ServiceName;
  enabled: boolean;
  monthly_budget_usd: number;
  settings: Record<string, unknown>;
}

export async function loadService(db: Db, name: ServiceName): Promise<ServiceRow> {
  const rows = await db.select<ServiceRow>('pipeline_services', `${eq('name', name)}&select=name,enabled,monthly_budget_usd,settings`);
  const row = rows[0];
  if (rows.length !== 1 || !row) throw new Error(`Service ${name} is not configured`);
  return { ...row, monthly_budget_usd: Number(row.monthly_budget_usd), settings: row.settings ?? {} };
}

export async function monthSpend(db: Db, service: ServiceName): Promise<number> {
  const value = Number(await db.rpc<number | string>('pipeline_month_spend', { p_service: service }));
  if (!Number.isFinite(value) || value < 0) throw new Error('Monthly spend is unreadable');
  return value;
}

export interface BudgetCheck { allowed: boolean; spentUsd: number; budgetUsd: number; estimateUsd: number }

/** True when this month's recorded spend plus the estimate fits the budget. */
export async function checkBudget(db: Db, service: ServiceRow, estimateUsd: number): Promise<BudgetCheck> {
  const spentUsd = await monthSpend(db, service.name);
  const budgetUsd = service.monthly_budget_usd;
  return { allowed: estimateUsd >= 0 && spentUsd + estimateUsd <= budgetUsd + 1e-9, spentUsd, budgetUsd, estimateUsd };
}

export interface SpendEntry { service: ServiceName; provider: 'apify' | 'openrouter'; ref: string; usd: number; estimated?: boolean }

/** Record a charge once per reference. `replace` updates an existing amount
 * (an Apify run's final usage can rise after it finishes). */
export async function recordSpend(db: Db, entry: SpendEntry, options: { replace?: boolean } = {}): Promise<void> {
  if (!Number.isFinite(entry.usd) || entry.usd < 0 || !entry.ref) return;
  await db.insert('pipeline_spend', [{
    service: entry.service, provider: entry.provider, ref: entry.ref.slice(0, 200),
    usd: Math.round(entry.usd * 1e6) / 1e6, estimated: entry.estimated === true,
  }], { onConflict: 'service,provider,ref', ...(options.replace ? { merge: true } : { ignoreDuplicates: true }) });
}

export function numberSetting(service: ServiceRow, key: string, fallback: number, min: number, max: number): number {
  const value = Number(service.settings[key]);
  return Number.isFinite(value) && value >= min && value <= max ? value : fallback;
}

export function stringSetting(service: ServiceRow, key: string, fallback: string, pattern: RegExp = /^.{1,200}$/): string {
  const value = service.settings[key];
  return typeof value === 'string' && pattern.test(value) ? value : fallback;
}

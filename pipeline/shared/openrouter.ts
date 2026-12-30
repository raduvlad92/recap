import type { Fetcher } from './db';

export class OpenRouterError extends Error {
  /** `code` is one of: http_<status>, refusal, length, invalid_json, incomplete, invalid_response.
   * `detail` is OpenRouter's own explanation without links, short enough to store. */
  constructor(readonly code: string, message: string, readonly costUsd: number | null = null, readonly generationId: string | null = null,
    readonly detail = '') {
    super(message); this.name = 'OpenRouterError';
  }
  /** OpenRouter refused the call for credit (402). Whether the key is really near its limit is for
   * creditStop() to say: a 402 also comes back for a request that needs more headroom than is left. */
  get budgetStop(): boolean { return this.code === 'http_402'; }
}

/** OpenRouter's message for storing: no links (they carry the key's id), no "To increase, visit ..." advice. */
export function providerDetail(message: unknown): string {
  return String(message ?? '').replace(/\s*To increase,?\s+visit\b[\s\S]*$/i, '').replace(/https?:\/\/\S+/g, '')
    .replace(/\s+/g, ' ').trim().slice(0, 160);
}

/** OpenRouter refuses any video request unless the key has at least this much of its limit left,
 * whatever the request would cost ("This request requires at least $1.00 in balance for video",
 * seen 30 December 2026 with $0.78 left). */
export const VIDEO_MIN_BALANCE_USD = 1;
/** Below this, a text or image request can fail for credit too. */
const NEAR_LIMIT_USD = 0.05;
const MAX_PAUSE_MS = 32 * 86_400_000;
const AFTER_RESET_MS = 10 * 60_000;

export interface KeyBudget { remainingUsd: number | null; resetsAt: string | null }

/** The key's remaining credit and when it resets, from GET /api/v1/key (free). Null when unreadable;
 * remainingUsd null means the key has no limit. */
export async function keyBudget(apiKey: string, fetcher: Fetcher = fetch): Promise<KeyBudget | null> {
  try {
    const response = await fetcher('https://openrouter.ai/api/v1/key', {
      headers: { authorization: 'Bearer ' + apiKey }, redirect: 'error', signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) { await response.body?.cancel(); return null; }
    const data = ((await response.json()) as { data?: Record<string, any> })?.data;
    if (!data || typeof data !== 'object') return null;
    const effective = data.effective_budget && typeof data.effective_budget === 'object' ? data.effective_budget : null;
    const remaining = effective ? effective.remaining_usd : data.limit_remaining;
    if (remaining !== null && !(typeof remaining === 'number' && Number.isFinite(remaining))) return null;
    return { remainingUsd: remaining, resetsAt: typeof effective?.resets_at === 'string' ? effective.resets_at : null };
  } catch {
    return null;
  }
}

/** For a 402: when to try again if the key really is near its limit, or null to treat the 402 as an
 * ordinary failure and retry. "Near" means less left than the request needs: OpenRouter's stated
 * minimum ("requires at least $X"), $1.00 for video, or a few cents otherwise. Paused until shortly
 * after the key's budget resets; a key that cannot be read pauses until next month, as before. */
export async function creditStop(error: OpenRouterError, apiKey: string, options: { video: boolean; now: Date; fetcher?: Fetcher }): Promise<string | null> {
  if (!error.budgetStop) return null;
  const { now } = options;
  const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 10)).toISOString();
  const budget = await keyBudget(apiKey, options.fetcher);
  if (!budget) return nextMonth;
  if (budget.remainingUsd === null) return null;
  const stated = Number(/at least \$([0-9]+(?:\.[0-9]+)?)/i.exec(error.detail)?.[1] ?? 0);
  const needed = Math.max(options.video ? VIDEO_MIN_BALANCE_USD : NEAR_LIMIT_USD, Number.isFinite(stated) ? stated : 0);
  if (budget.remainingUsd >= needed) return null;
  const reset = Date.parse(budget.resetsAt ?? '');
  return reset > now.getTime() && reset - now.getTime() <= MAX_PAUSE_MS ? new Date(reset + AFTER_RESET_MS).toISOString() : nextMonth;
}

export type InputPart = { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }
  | { type: 'video_url'; video_url: { url: string } };

export interface JsonCall {
  apiKey: string;
  model: string;
  system: string;
  user: string | InputPart[];
  schemaName: string;
  schema: Record<string, unknown>;
  maxTokens: number;
  reasoningEffort?: 'low' | 'medium' | 'high';
  timeoutMs?: number;
  fetcher?: Fetcher;
}

export interface JsonResult<T> {
  value: T;
  generationId: string;
  model: string;
  provider: string | null;
  costUsd: number | null;
  promptTokens: number | null;
  completionTokens: number | null;
}

const ENDPOINT = 'https://openrouter.ai/api/v1/chat/completions';

/** One structured-output call. Requires providers that support every
 * parameter, denies prompt retention, and returns the charged cost. */
export async function callJson<T>(call: JsonCall): Promise<JsonResult<T>> {
  const response = await (call.fetcher ?? fetch)(ENDPOINT, {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + call.apiKey,
      'content-type': 'application/json',
      'http-referer': 'https://recap.filternode.dev',
      'x-title': 'recap pipeline',
    },
    body: JSON.stringify({
      model: call.model,
      messages: [{ role: 'system', content: call.system }, { role: 'user', content: call.user }],
      max_tokens: call.maxTokens,
      response_format: { type: 'json_schema', json_schema: { name: call.schemaName, strict: true, schema: call.schema } },
      provider: { require_parameters: true, data_collection: 'deny' },
      usage: { include: true },
      ...(call.reasoningEffort ? { reasoning: { effort: call.reasoningEffort, exclude: true } } : {}),
    }),
    signal: AbortSignal.timeout(call.timeoutMs ?? 120_000),
  });
  const text = await response.text();
  let raw: Record<string, any>;
  try { raw = JSON.parse(text); }
  catch { throw new OpenRouterError(response.ok ? 'invalid_response' : `http_${response.status}`, `OpenRouter returned HTTP ${response.status}`); }
  if (!response.ok || raw.error) {
    const status = Number.isInteger(raw.error?.code) ? raw.error.code : response.status;
    throw new OpenRouterError(`http_${status}`, `OpenRouter error ${status}: ${String(raw.error?.message ?? '').slice(0, 200)}`, null, null,
      providerDetail(raw.error?.message));
  }
  const usage = raw.usage ?? {};
  const costUsd = typeof usage.cost === 'number' && Number.isFinite(usage.cost) && usage.cost >= 0 ? usage.cost : null;
  const id = typeof raw.id === 'string' && raw.id ? raw.id : null;
  const choice = Array.isArray(raw.choices) ? raw.choices[0] : undefined;
  if (!choice || !id) throw new OpenRouterError('incomplete', 'OpenRouter returned no answer', costUsd, id);
  if (choice.message?.refusal) throw new OpenRouterError('refusal', 'The model refused', costUsd, id);
  if (choice.finish_reason === 'length') throw new OpenRouterError('length', 'The answer hit the output limit', costUsd, id);
  let value: T;
  try { value = JSON.parse(String(choice.message?.content ?? '')); }
  catch { throw new OpenRouterError('invalid_json', 'The answer was not valid JSON', costUsd, id); }
  return {
    value, generationId: id, model: String(raw.model ?? call.model), provider: typeof raw.provider === 'string' ? raw.provider : null, costUsd,
    promptTokens: Number.isFinite(usage.prompt_tokens) ? usage.prompt_tokens : null,
    completionTokens: Number.isFinite(usage.completion_tokens) ? usage.completion_tokens : null,
  };
}

/** Conservative cost estimate: about three characters per token, full output. */
export function estimateCallUsd(inputChars: number, maxOutputTokens: number, inputUsdPerMillion: number, outputUsdPerMillion: number): number {
  return (Math.ceil(inputChars / 3) * inputUsdPerMillion + maxOutputTokens * outputUsdPerMillion) / 1e6;
}

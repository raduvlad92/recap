import type { Fetcher } from './db';

export class OpenRouterError extends Error {
  /** `code` is one of: http_<status>, refusal, length, invalid_json, incomplete, invalid_response. */
  constructor(readonly code: string, message: string, readonly costUsd: number | null = null, readonly generationId: string | null = null) {
    super(message); this.name = 'OpenRouterError';
  }
  /** The key's own credit limit or the account balance stopped the call. */
  get budgetStop(): boolean { return this.code === 'http_402'; }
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
    throw new OpenRouterError(`http_${status}`, `OpenRouter error ${status}: ${String(raw.error?.message ?? '').slice(0, 200)}`);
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

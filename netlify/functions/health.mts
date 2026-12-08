import type { Config } from '@netlify/functions';
import { collectionHealth } from './_shared/collect-handler';
import { pipelineV2Health } from './_shared/pipeline-v2-health';
import { json } from './_shared/security';

// Plain /api/health reads no database (deploys poll it). ?pipeline=v2 adds the
// Pipeline v2 checks: a status and the names of failing checks, nothing private.
export default async (request: Request): Promise<Response> => {
  if (request.method !== 'GET') return json({ error: { code: 'method_not_allowed', message: 'Use GET.' } }, 405);
  const wantsPipeline = new URL(request.url).searchParams.get('pipeline') === 'v2';
  return json(wantsPipeline ? { ...collectionHealth(), pipelineV2: await pipelineV2Health() } : collectionHealth());
};
export const config: Config = { path: '/api/health' };

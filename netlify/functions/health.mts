import type { Config } from '@netlify/functions';
import { collectionHealth } from './_shared/collect-handler';
import { pipelineSection } from './_shared/health-pipeline';
import { pipelineV2Health } from './_shared/pipeline-v2-health';
import { json } from './_shared/security';

// Deploys poll /api/health, so it always answers 200. `pipeline` is a status and short check names
// from two small database reads, cached for five minutes and limited to three seconds
// (_shared/health-pipeline.ts). ?pipeline=v2 adds the fuller Pipeline v2 checks. Nothing private.
export default async (request: Request): Promise<Response> => {
  if (request.method !== 'GET') return json({ error: { code: 'method_not_allowed', message: 'Use GET.' } }, 405);
  const wantsPipeline = new URL(request.url).searchParams.get('pipeline') === 'v2';
  const [pipeline, pipelineV2] = await Promise.all([pipelineSection(), wantsPipeline ? pipelineV2Health() : undefined]);
  return json({ ...collectionHealth(), pipeline, ...(pipelineV2 && { pipelineV2 }) });
};
export const config: Config = { path: '/api/health' };

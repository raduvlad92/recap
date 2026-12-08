import type { Env } from '../netlify/functions/_shared/security';
import { CollectionError } from '../netlify/functions/_shared/security';
import { withHostRuntime } from '../netlify/functions/_shared/host-runtime';
import { downloadFromSourceService } from './source-service';

export interface Bindings {
  [key: string]: unknown;
  APP_URL: string;
  RELEASE_SHA: string;
  HOSTING_MODE: 'shadow' | 'active';
  ASSETS?: { fetch(request: Request): Promise<Response> };
  SOURCE_DOWNLOADER?: { fetch(request: Request): Promise<Response> };
}
export const bindingEnv = (bindings: Bindings): Env => name => typeof bindings[name] === 'string' ? bindings[name] as string : undefined;
export const runWithBindings = <T>(bindings: Bindings, action: () => T): T => withHostRuntime({ env: bindingEnv(bindings), download: (url, options) => {
  if (bindings.SOURCE_TRANSPORT_VERIFIED !== 'true') throw new CollectionError(503, 'source_transport_unverified', 'Source transport is still being verified.');
  return downloadFromSourceService(bindings.SOURCE_DOWNLOADER, url, options);
} }, action);

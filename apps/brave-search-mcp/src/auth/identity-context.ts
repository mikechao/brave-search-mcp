import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

export type TransportKind = 'stdio' | 'http';

export type AuthSource
  = 'none'
    | 'stdio-process'
    | 'stdio-env'
    | 'http-api-key'
    | 'jwt'
    | 'oauth'
    | 'mtls';

export interface CallerIdentity {
  transport: TransportKind;
  authSource: AuthSource;
  callerId?: string;
  scopes?: string[];
}

export interface RequestContext {
  requestId: string;
  identity: CallerIdentity;
}

const contextStorage = new AsyncLocalStorage<RequestContext | { identity: CallerIdentity; requestId?: undefined }>();

export function createRequestContext(identity: CallerIdentity, requestId: string = randomUUID()): RequestContext {
  return { requestId, identity };
}

export function runWithRequestContext<T>(context: RequestContext, fn: () => T): T {
  return contextStorage.run(context, fn);
}

export function runWithCallerIdentity<T>(identity: CallerIdentity, fn: () => T): T {
  return contextStorage.run({ identity }, fn);
}

export function getRequestContext(): RequestContext | undefined {
  const context = contextStorage.getStore();
  return context?.requestId === undefined ? undefined : context;
}

export function getCallerIdentity(): CallerIdentity | undefined {
  return contextStorage.getStore()?.identity;
}

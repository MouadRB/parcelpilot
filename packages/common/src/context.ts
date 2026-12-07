import { AsyncLocalStorage } from 'node:async_hooks';

export const ROLES = ['admin', 'staff', 'customer'] as const;
export type Role = (typeof ROLES)[number];

export interface AuthUser {
  id: string;
  role: Role;
  email: string;
  customerId: string | null;
}

/**
 * Per-request context propagated through async calls with AsyncLocalStorage.
 * It carries the correlation id (distributed log correlation) and the
 * authenticated user (user context propagation to downstream services).
 */
export interface RequestContext {
  correlationId: string;
  user?: AuthUser;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn);
}

export function getContext(): RequestContext | undefined {
  return storage.getStore();
}

export function getCorrelationId(): string | undefined {
  return storage.getStore()?.correlationId;
}

const CORRELATION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

/** Accepts a client supplied correlation id only if it is safe to log and forward. */
export function isValidCorrelationId(value: unknown): value is string {
  return typeof value === 'string' && CORRELATION_ID_PATTERN.test(value);
}

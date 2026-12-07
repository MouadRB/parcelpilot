/**
 * Small helpers to read configuration from environment variables with
 * explicit defaults and fail-fast validation.
 */
export function env(name: string, fallback?: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    if (fallback === undefined) {
      throw new Error(`Missing required environment variable ${name}`);
    }
    return fallback;
  }
  return value;
}

export function envInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new Error(`Environment variable ${name} must be a number, got "${raw}"`);
  }
  return value;
}

export function envBool(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return ['true', '1', 'yes', 'on'].includes(raw.toLowerCase());
}

export const SERVICE_NAME = env('SERVICE_NAME', 'unknown-service');

/** Image version, set at build time (docker build --build-arg APP_VERSION=1.1). */
export const APP_VERSION = env('APP_VERSION', 'dev');

/** Pod name, injected by the Kubernetes Downward API (empty outside Kubernetes). */
export const POD_NAME = process.env.POD_NAME ?? '';

export type CommunicationMode = 'sync' | 'hybrid';

/**
 * Phase 2 offers two inter-service communication solutions:
 *  - sync:   the Order Service orchestrates every step over REST
 *  - hybrid: REST for the steps that need an immediate answer, RabbitMQ events for the rest
 */
export function communicationMode(): CommunicationMode {
  const mode = env('COMMUNICATION_MODE', 'hybrid').toLowerCase();
  if (mode !== 'sync' && mode !== 'hybrid') {
    throw new Error(`COMMUNICATION_MODE must be "sync" or "hybrid", got "${mode}"`);
  }
  return mode;
}

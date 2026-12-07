import crypto from 'node:crypto';
import type { Server } from 'node:http';
import express, { Express, NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { APP_VERSION, POD_NAME, SERVICE_NAME, envInt } from './config';
import { isValidCorrelationId, runWithContext } from './context';
import { AppError } from './errors';
import { logger } from './logger';
import {
  httpRequestDuration,
  httpRequestErrorsTotal,
  httpRequestsInProgress,
  httpRequestsTotal,
  registry,
} from './metrics';
import { generalRateLimiter } from './rate-limit';

export interface HealthCheck {
  name: string;
  /** A failing critical check makes the service DOWN (HTTP 503), otherwise DEGRADED. */
  critical: boolean;
  check: () => Promise<boolean> | boolean;
}

const QUIET_PATHS = new Set(['/health', '/ready', '/metrics']);

/** A dependency check slower than this counts as failed (the probe must answer quickly). */
const READINESS_CHECK_TIMEOUT_MS = envInt('READINESS_CHECK_TIMEOUT_MS', 2000);

async function runCheck(check: HealthCheck): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), READINESS_CHECK_TIMEOUT_MS);
  });
  try {
    return await Promise.race([Promise.resolve(check.check()), timeout]);
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Phase 7: identifies the pod (Kubernetes Downward API) and the image version
 * that served the request, to make load balancing and rolling updates visible.
 */
function instanceHeaders(_req: Request, res: Response, next: NextFunction): void {
  if (POD_NAME) res.setHeader('X-Pod-Name', POD_NAME);
  res.setHeader('X-App-Version', APP_VERSION);
  next();
}

/** Correlation id: reuse the incoming X-Correlation-ID (from the gateway) or generate one. */
function correlationMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.header('x-correlation-id');
  const correlationId = isValidCorrelationId(incoming) ? incoming : crypto.randomUUID();
  req.correlationId = correlationId;
  res.setHeader('X-Correlation-ID', correlationId);
  runWithContext({ correlationId }, () => next());
}

function routeLabel(req: Request): string {
  if (req.route?.path) return `${req.baseUrl}${String(req.route.path)}`;
  return 'unmatched';
}

/** Records http_requests_total, http_request_duration_seconds, in-progress and errors. */
function metricsMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (req.path === '/metrics') return next();
  const startedAt = process.hrtime.bigint();
  const progressLabels = { service: SERVICE_NAME, method: req.method };
  httpRequestsInProgress.inc(progressLabels);
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    httpRequestsInProgress.dec(progressLabels);
    const labels = { service: SERVICE_NAME, method: req.method, endpoint: routeLabel(req), status: String(res.statusCode) };
    httpRequestsTotal.inc(labels);
    httpRequestDuration.observe(labels, Number(process.hrtime.bigint() - startedAt) / 1e9);
    if (res.statusCode >= 400) httpRequestErrorsTotal.inc(labels);
  };
  res.on('finish', finish);
  res.on('close', finish);
  next();
}

/** Logs "request received" and "response sent" (entry and exit points). */
function requestLogger(req: Request, res: Response, next: NextFunction): void {
  if (QUIET_PATHS.has(req.path)) return next();
  const startedAt = Date.now();
  const correlationId = req.correlationId;
  logger.info('http.request.received', `${req.method} ${req.originalUrl}`, {
    correlationId,
    method: req.method,
    path: req.originalUrl,
    clientIp: req.ip,
    userId: req.header('x-user-id'),
  });
  res.on('finish', () => {
    const meta = {
      correlationId,
      method: req.method,
      path: req.originalUrl,
      endpoint: routeLabel(req),
      statusCode: res.statusCode,
      durationMs: Date.now() - startedAt,
      userId: req.user?.id ?? req.header('x-user-id'),
    };
    const message = `${req.method} ${req.originalUrl} -> ${res.statusCode}`;
    if (res.statusCode >= 500) logger.error('http.response.sent', message, meta);
    else if (res.statusCode >= 400) logger.warn('http.response.sent', message, meta);
    else logger.info('http.response.sent', message, meta);
  });
  next();
}

export interface AppOptions {
  healthChecks?: HealthCheck[];
  /** Paths exempt from the general per-IP rate limit (e.g. the gateway's token verification). */
  rateLimitExemptPaths?: string[];
}

export function createApp(options: AppOptions = {}): Express {
  const app = express();
  app.disable('x-powered-by');
  // requests arrive through the NGINX gateway (one proxy hop)
  app.set('trust proxy', 1);

  app.use(instanceHeaders);
  app.use(express.json({ limit: '100kb' }));
  app.use(correlationMiddleware);
  app.use(metricsMiddleware);
  app.use(requestLogger);

  // Liveness: the process answers. It never checks dependencies, otherwise a
  // database outage would make Kubernetes restart every replica in a loop.
  app.get('/health', (_req, res) => {
    res.json({
      status: 'UP',
      service: SERVICE_NAME,
      version: APP_VERSION,
      pod: POD_NAME,
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  });

  // Readiness: the service can handle requests (its critical dependencies answer).
  // A non-ready pod is removed from the Service endpoints but not restarted.
  app.get('/ready', async (_req, res) => {
    const healthChecks = options.healthChecks ?? [];
    const results = await Promise.all(healthChecks.map(runCheck));
    const checks: Record<string, 'UP' | 'DOWN'> = {};
    let status: 'UP' | 'DEGRADED' | 'DOWN' = 'UP';
    for (const [index, check] of healthChecks.entries()) {
      const ok = results[index];
      checks[check.name] = ok ? 'UP' : 'DOWN';
      if (!ok) status = check.critical ? 'DOWN' : status === 'DOWN' ? 'DOWN' : 'DEGRADED';
    }
    res.status(status === 'DOWN' ? 503 : 200).json({
      status,
      service: SERVICE_NAME,
      version: APP_VERSION,
      pod: POD_NAME,
      uptimeSeconds: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
      checks,
    });
  });

  app.get('/metrics', async (_req, res) => {
    res.setHeader('Content-Type', registry.contentType);
    res.send(await registry.metrics());
  });

  app.use(generalRateLimiter(options.rateLimitExemptPaths));
  return app;
}

function pgErrorToAppError(error: unknown): AppError | undefined {
  const code = (error as { code?: unknown } | undefined)?.code;
  if (code === '22P02') return new AppError(400, 'INVALID_INPUT', 'Malformed identifier or value');
  if (code === '23505') return new AppError(409, 'DUPLICATE', 'Resource already exists');
  if (code === '23503') return new AppError(409, 'REFERENCE_CONSTRAINT', 'Resource is referenced by other data');
  return undefined;
}

export function errorHandler(error: unknown, req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) return next(error);
  const correlationId = req.correlationId;

  let appError: AppError;
  if (error instanceof AppError) {
    appError = error;
  } else if (error instanceof ZodError) {
    appError = new AppError(
      400,
      'VALIDATION_ERROR',
      'Request validation failed',
      error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    );
  } else if ((error as { type?: string }).type === 'entity.parse.failed') {
    appError = new AppError(400, 'INVALID_JSON', 'Request body is not valid JSON');
  } else if ((error as { type?: string }).type === 'entity.too.large') {
    appError = new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large');
  } else {
    appError = pgErrorToAppError(error) ?? new AppError(500, 'INTERNAL_ERROR', 'An unexpected error occurred');
  }

  if (appError.statusCode >= 500) {
    logger.error('http.request.failed', appError.message, { correlationId, path: req.originalUrl, errorCode: appError.code, error });
  } else {
    logger.warn('http.request.rejected', appError.message, { correlationId, path: req.originalUrl, errorCode: appError.code });
  }

  res.status(appError.statusCode).json({
    error: {
      code: appError.code,
      message: appError.message,
      ...(appError.details !== undefined ? { details: appError.details } : {}),
    },
    correlationId,
  });
}

/** Adds the 404 handler and the error handler; call after registering the routes. */
export function finalizeApp(app: Express): void {
  app.use((req: Request, res: Response) => {
    res.status(404).json({
      error: { code: 'ROUTE_NOT_FOUND', message: `No route for ${req.method} ${req.path}` },
      correlationId: req.correlationId,
    });
  });
  app.use(errorHandler);
}

/** Starts the HTTP server with graceful shutdown on SIGTERM/SIGINT. */
export function startServer(app: Express, port: number, onShutdown?: () => Promise<void>): Server {
  const server = app.listen(port, () => {
    logger.info('service.started', `${SERVICE_NAME} listening on port ${port}`, { port });
  });

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info('service.stopping', `Received ${signal}, shutting down gracefully`, { signal });
    const forceExit = setTimeout(() => process.exit(1), 10_000);
    forceExit.unref();
    server.close(async () => {
      try {
        await onShutdown?.();
      } catch (error) {
        logger.error('service.shutdown.failed', 'Error during shutdown', { error });
      }
      await logger.flush();
      process.exit(0);
    });
    // in-flight requests finish (zero-downtime rolling updates); idle keep-alive
    // connections are closed now, and the 10 s timer bounds the drain
    server.closeIdleConnections();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => {
    logger.error('process.unhandled_rejection', 'Unhandled promise rejection', { error: reason });
  });
  return server;
}

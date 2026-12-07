import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { SERVICE_NAME, envBool, envInt } from './config';
import { logger } from './logger';
import { rateLimitRejectedTotal } from './metrics';

/**
 * Rate limiting (Phase 5 - Feature 5) with express-rate-limit.
 * Disable it for load / resilience tests with RATE_LIMIT_ENABLED=false.
 */
export interface RateLimiterOptions {
  name: string;
  windowMs: number;
  limit: number;
  keyGenerator?: (req: Request) => string;
  skip?: (req: Request) => boolean;
  /** Do not count requests that ended with a status >= 400. */
  skipFailedRequests?: boolean;
  /** Do not count requests that ended with a status < 400. */
  skipSuccessfulRequests?: boolean;
}

const passThrough: RequestHandler = (_req: Request, _res: Response, next: NextFunction) => next();

export function createRateLimiter(options: RateLimiterOptions): RequestHandler {
  if (!envBool('RATE_LIMIT_ENABLED', true)) return passThrough;
  return rateLimit({
    windowMs: options.windowMs,
    limit: options.limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: options.keyGenerator,
    skip: options.skip,
    skipFailedRequests: options.skipFailedRequests ?? false,
    skipSuccessfulRequests: options.skipSuccessfulRequests ?? false,
    handler: (req, res) => {
      rateLimitRejectedTotal.inc({ service: SERVICE_NAME, limiter: options.name });
      logger.warn('rate_limit.exceeded', `Rate limit "${options.name}" exceeded`, {
        limiter: options.name,
        clientIp: req.ip,
        path: req.originalUrl,
      });
      res.status(429).json({
        error: {
          code: 'RATE_LIMIT_EXCEEDED',
          message: `Too many requests (${options.name}: max ${options.limit} per ${Math.round(options.windowMs / 1000)}s)`,
        },
        correlationId: req.correlationId,
      });
    },
  });
}

/**
 * General API limit: 100 requests per 15 minutes per client IP.
 * Health, metrics and service-to-service (/internal) endpoints are exempt.
 */
export function generalRateLimiter(exemptPaths: string[] = []): RequestHandler {
  const exempt = new Set(['/health', '/ready', '/metrics', ...exemptPaths]);
  return createRateLimiter({
    name: 'general',
    windowMs: envInt('RATE_LIMIT_GENERAL_WINDOW_MS', 15 * 60 * 1000),
    limit: envInt('RATE_LIMIT_GENERAL_MAX', 100),
    skip: (req) => exempt.has(req.path) || req.path.startsWith('/internal/'),
  });
}

/** Key a limiter by the authenticated user (falls back to the client IP). */
export function userKey(req: Request): string {
  return req.user?.id ?? req.header('x-user-id') ?? req.ip ?? 'anonymous';
}

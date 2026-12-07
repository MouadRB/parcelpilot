import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from './config';
import { AuthUser, ROLES, Role, getContext } from './context';
import { forbidden, unauthorized } from './errors';

/**
 * Phase 4 - Authentication & Authorization.
 *
 * The API gateway validates the JWT (auth_request -> auth-service /auth/verify)
 * and propagates the user context in X-User-* headers. Services re-verify the
 * same token (defense in depth, zero-trust) and enforce RBAC permissions.
 */

export const JWT_ISSUER = 'ecommerce-auth-service';
export const JWT_AUDIENCE = 'ecommerce-api';

function jwtSecret(): string {
  const secret = env('JWT_SECRET');
  if (secret.length < 32) throw new Error('JWT_SECRET must be at least 32 characters long');
  return secret;
}

export function signAccessToken(user: AuthUser, expiresInSeconds: number): string {
  return jwt.sign({ role: user.role, email: user.email, customerId: user.customerId, type: 'access' }, jwtSecret(), {
    algorithm: 'HS256',
    subject: user.id,
    issuer: JWT_ISSUER,
    audience: JWT_AUDIENCE,
    expiresIn: expiresInSeconds,
    jwtid: crypto.randomUUID(),
  });
}

export class InvalidTokenError extends Error {}

export function verifyAccessToken(token: string): AuthUser {
  let payload: string | jwt.JwtPayload;
  try {
    payload = jwt.verify(token, jwtSecret(), { algorithms: ['HS256'], issuer: JWT_ISSUER, audience: JWT_AUDIENCE });
  } catch (error) {
    throw new InvalidTokenError(error instanceof Error ? error.message : 'invalid token');
  }
  if (typeof payload === 'string' || payload.type !== 'access' || typeof payload.sub !== 'string') {
    throw new InvalidTokenError('not an access token');
  }
  if (!ROLES.includes(payload.role as Role) || typeof payload.email !== 'string') {
    throw new InvalidTokenError('malformed token claims');
  }
  return {
    id: payload.sub,
    role: payload.role as Role,
    email: payload.email,
    customerId: typeof payload.customerId === 'string' ? payload.customerId : null,
  };
}

export function extractBearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const [scheme, token] = header.split(' ');
  return scheme?.toLowerCase() === 'bearer' && token ? token : null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
      correlationId?: string;
    }
  }
}

/** Requires a valid access token and attaches the user to the request and the async context. */
export function authenticate(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req.header('authorization'));
  if (!token) {
    res.setHeader('WWW-Authenticate', 'Bearer');
    throw unauthorized('Missing bearer token');
  }
  try {
    const user = verifyAccessToken(token);
    req.user = user;
    const context = getContext();
    if (context) context.user = user;
    next();
  } catch (error) {
    if (error instanceof InvalidTokenError) {
      res.setHeader('WWW-Authenticate', 'Bearer error="invalid_token"');
      throw unauthorized('Invalid or expired access token');
    }
    throw error;
  }
}

// ---------------------------------------------------------------------- RBAC
export const PERMISSIONS = {
  // orders
  'orders:create': ['admin', 'customer'],
  'orders:read:own': ['admin', 'staff', 'customer'],
  'orders:read:all': ['admin', 'staff'],
  'orders:update_status': ['admin', 'staff'],
  'orders:cancel:own': ['admin', 'staff', 'customer'],
  'orders:cancel:any': ['admin', 'staff'],
  'orders:delete': ['admin'],
  // customers
  'customers:read:own': ['admin', 'staff', 'customer'],
  'customers:read:all': ['admin', 'staff'],
  'customers:create': ['admin', 'staff'],
  'customers:update:own': ['admin', 'staff', 'customer'],
  'customers:update:any': ['admin', 'staff'],
  'customers:delete': ['admin'],
  // products / inventory
  'products:read': ['admin', 'staff', 'customer'],
  'products:create': ['admin', 'staff'],
  'products:update': ['admin', 'staff'],
  'products:delete': ['admin'],
  // payments
  'payments:read:own': ['admin', 'staff', 'customer'],
  'payments:read:all': ['admin', 'staff'],
  // shipments
  'shipments:read:own': ['admin', 'staff', 'customer'],
  'shipments:read:all': ['admin', 'staff'],
  'shipments:update_status': ['admin', 'staff'],
  // notifications
  'notifications:read:own': ['admin', 'staff', 'customer'],
  'notifications:read:all': ['admin', 'staff'],
  // carts (customer profiles only)
  'carts:own': ['customer'],
  // users & operations
  'users:read': ['admin'],
  'users:create': ['admin'],
  'system:operate': ['admin'],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export function hasPermission(user: AuthUser | undefined, permission: Permission): boolean {
  if (!user) return false;
  return (PERMISSIONS[permission] as readonly Role[]).includes(user.role);
}

/** Allows the request when the user holds at least one of the permissions. */
export function requirePermission(...permissions: Permission[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) throw unauthorized();
    if (!permissions.some((permission) => hasPermission(req.user, permission))) throw forbidden();
    next();
  };
}

/** Ownership check: staff/admin with the `all` permission, or a customer acting on their own data. */
export function canAccessCustomerResource(
  user: AuthUser,
  resourceCustomerId: string | null,
  allPermission: Permission,
  ownPermission: Permission,
): boolean {
  if (hasPermission(user, allPermission)) return true;
  return hasPermission(user, ownPermission) && user.customerId !== null && user.customerId === resourceCustomerId;
}

// ------------------------------------------------- service-to-service calls
function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

export function internalApiKey(): string {
  return env('INTERNAL_API_KEY');
}

/**
 * Protects /internal/* endpoints (never routed by the gateway) with a shared
 * service key sent as `X-Internal-Token` (or `Authorization: Bearer` for Alertmanager).
 */
export function requireInternal(req: Request, _res: Response, next: NextFunction): void {
  const provided = req.header('x-internal-token') ?? extractBearerToken(req.header('authorization'));
  if (!provided || !safeEqual(provided, internalApiKey())) {
    throw forbidden('Internal endpoint: invalid service credentials');
  }
  next();
}

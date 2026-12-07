import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import {
  AppError,
  ServiceClient,
  UpstreamError,
  addressSchema,
  authenticate,
  conflict,
  createCounter,
  createRateLimiter,
  extractBearerToken,
  InvalidTokenError,
  logger,
  notFound,
  paginationSchema,
  requirePermission,
  serviceUnavailable,
  unauthorized,
  verifyAccessToken,
} from '@ecom/common';
import { TokenService } from './tokens';
import { UserRepository, toAuthUser, toPublicUser } from './users';

const loginsTotal = createCounter({
  name: 'auth_logins_total',
  help: 'Login attempts by result',
  labelNames: ['result'] as const,
});
const registrationsTotal = createCounter({
  name: 'auth_registrations_total',
  help: 'Customer registrations by result',
  labelNames: ['result'] as const,
});
const tokenRefreshesTotal = createCounter({
  name: 'auth_token_refreshes_total',
  help: 'Refresh token exchanges by result',
  labelNames: ['result'] as const,
});
const tokenVerificationsTotal = createCounter({
  name: 'auth_token_verifications_total',
  help: 'Gateway token verifications by result',
  labelNames: ['result'] as const,
});

const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128)
  .regex(/[A-Za-z]/, 'Password must contain a letter')
  .regex(/[0-9]/, 'Password must contain a digit');

const registerSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: passwordSchema,
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  phone: z.string().trim().max(30).optional(),
  address: addressSchema.optional(),
});

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1).max(128),
});

const refreshSchema = z.object({ refreshToken: z.string().min(20).max(200) });

const createUserSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: passwordSchema,
  role: z.enum(['admin', 'staff']),
});

interface CustomerDto {
  id: string;
}

export function authRouter(users: UserRepository, tokens: TokenService, customers: ServiceClient): Router {
  const router = Router();

  /** POST /auth/register: creates the customer profile (Customer Service) and a customer account. */
  router.post('/register', async (req, res) => {
    const input = registerSchema.parse(req.body);
    if (await users.findByEmail(input.email)) {
      registrationsTotal.inc({ result: 'duplicate' });
      throw conflict('EMAIL_ALREADY_REGISTERED', 'An account with this email already exists');
    }

    // Idempotency key: a retried call returns the same customer instead of a 409
    const idempotencyKey = crypto.randomUUID();
    let customer: CustomerDto;
    try {
      customer = await customers.post<CustomerDto>(
        '/internal/customers',
        { firstName: input.firstName, lastName: input.lastName, email: input.email, phone: input.phone, address: input.address },
        { headers: { 'Idempotency-Key': idempotencyKey } },
      );
    } catch (error) {
      registrationsTotal.inc({ result: 'failed' });
      if (error instanceof UpstreamError && error.kind === 'client') {
        throw new AppError(error.statusCode ?? 400, error.errorCode ?? 'CUSTOMER_REJECTED', 'Customer profile could not be created', error.errorDetails);
      }
      throw serviceUnavailable('CUSTOMER_SERVICE_UNAVAILABLE', 'Registration is temporarily unavailable, please retry later');
    }

    let user;
    try {
      user = await users.create({ email: input.email, password: input.password, role: 'customer', customerId: customer.id });
    } catch (error) {
      // compensation: do not leave an orphan customer profile behind
      await customers.delete(`/internal/customers/${customer.id}`).catch((compensationError) =>
        logger.error('auth.register.compensation_failed', 'Could not delete orphan customer profile', {
          customerId: customer.id,
          error: compensationError,
        }),
      );
      registrationsTotal.inc({ result: 'failed' });
      if ((error as { code?: string }).code === '23505') {
        throw conflict('EMAIL_ALREADY_REGISTERED', 'An account with this email already exists');
      }
      throw error;
    }

    registrationsTotal.inc({ result: 'success' });
    logger.info('auth.registered', 'Customer account registered', { userId: user.id, customerId: customer.id });
    const authUser = toAuthUser(user);
    res.status(201).json({ ...(await tokens.issue(authUser)), user: toPublicUser(user) });
  });

  // brute-force protection: only failed attempts count
  const loginLimiter = createRateLimiter({
    name: 'login',
    windowMs: 15 * 60 * 1000,
    limit: 10,
    keyGenerator: (req) => `${req.ip}:${String(req.body?.email ?? '').toLowerCase()}`,
    skipSuccessfulRequests: true,
  });

  /** POST /auth/login: returns an access token (JWT) and a refresh token. */
  router.post('/login', loginLimiter, async (req, res) => {
    const input = loginSchema.parse(req.body);
    const user = await users.verifyCredentials(input.email, input.password);
    if (!user) {
      loginsTotal.inc({ result: 'failure' });
      logger.warn('auth.login.failed', 'Invalid login attempt', { email: input.email, clientIp: req.ip });
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');
    }
    loginsTotal.inc({ result: 'success' });
    logger.info('auth.login.succeeded', 'User logged in', { userId: user.id, userRole: user.role });
    res.json({ ...(await tokens.issue(toAuthUser(user))), user: toPublicUser(user) });
  });

  /** POST /auth/refresh: rotates the refresh token and returns a new token pair. */
  router.post('/refresh', async (req, res) => {
    const { refreshToken } = refreshSchema.parse(req.body);
    let rotated;
    try {
      rotated = await tokens.rotate(refreshToken);
    } catch (error) {
      tokenRefreshesTotal.inc({ result: 'failure' });
      throw error;
    }
    const user = await users.findById(rotated.userId);
    if (!user) {
      tokenRefreshesTotal.inc({ result: 'failure' });
      throw unauthorized('User no longer exists');
    }
    tokenRefreshesTotal.inc({ result: 'success' });
    res.json({
      tokenType: 'Bearer',
      accessToken: tokens.accessTokenFor(toAuthUser(user)),
      expiresIn: tokens.accessTtl,
      refreshToken: rotated.newToken,
      refreshExpiresIn: tokens.refreshTtl,
      user: toPublicUser(user),
    });
  });

  /** POST /auth/logout: revokes the refresh token. */
  router.post('/logout', async (req, res) => {
    const { refreshToken } = refreshSchema.parse(req.body);
    await tokens.revoke(refreshToken);
    res.status(204).end();
  });

  /**
   * GET /auth/verify: called by the NGINX gateway (auth_request) for every
   * protected route. 200 + X-User-* headers when the JWT is valid, 401 otherwise.
   */
  router.get('/verify', (req, res) => {
    const token = extractBearerToken(req.header('authorization'));
    if (!token) {
      tokenVerificationsTotal.inc({ result: 'missing' });
      res.setHeader('WWW-Authenticate', 'Bearer');
      res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Missing bearer token' } });
      return;
    }
    try {
      const user = verifyAccessToken(token);
      tokenVerificationsTotal.inc({ result: 'valid' });
      res.setHeader('X-User-Id', user.id);
      res.setHeader('X-User-Role', user.role);
      res.setHeader('X-User-Email', user.email);
      if (user.customerId) res.setHeader('X-Customer-Id', user.customerId);
      res.json({ valid: true, user });
    } catch (error) {
      if (!(error instanceof InvalidTokenError)) throw error;
      tokenVerificationsTotal.inc({ result: 'invalid' });
      logger.warn('auth.token.invalid', 'Rejected invalid access token', { reason: error.message });
      res.setHeader('WWW-Authenticate', 'Bearer error="invalid_token"');
      res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Invalid or expired access token' } });
    }
  });

  /** GET /auth/me: profile of the authenticated user. */
  router.get('/me', authenticate, async (req, res) => {
    const user = await users.findById(req.user!.id);
    if (!user) throw notFound('User', req.user!.id);
    res.json(toPublicUser(user));
  });

  return router;
}

/** Admin-only user management: create staff/admin accounts. */
export function usersRouter(users: UserRepository): Router {
  const router = Router();
  router.use(authenticate);

  router.get('/', requirePermission('users:read'), async (req, res) => {
    const { limit, offset } = paginationSchema.parse(req.query);
    const rows = await users.list(limit, offset);
    res.json({ data: rows.map(toPublicUser), limit, offset });
  });

  router.post('/', requirePermission('users:create'), async (req, res) => {
    const input = createUserSchema.parse(req.body);
    if (await users.findByEmail(input.email)) throw conflict('EMAIL_ALREADY_REGISTERED', 'An account with this email already exists');
    const user = await users.create({ ...input, customerId: null });
    logger.info('users.created', `Created ${input.role} account`, { createdUserId: user.id, role: input.role });
    res.status(201).json(toPublicUser(user));
  });

  return router;
}

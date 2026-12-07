import { Router } from 'express';
import { z } from 'zod';
import {
  AppError,
  authenticate,
  canAccessCustomerResource,
  createRateLimiter,
  envInt,
  forbidden,
  notFound,
  paginationSchema,
  parseUuid,
  requireInternal,
  requirePermission,
} from '@ecom/common';
import { ChaosController } from './gateway';
import { Payment, PaymentRepository } from './repository';
import { PaymentService } from './payments';

export const paymentMethodSchema = z
  .object({
    type: z.enum(['card', 'paypal']).default('card'),
    token: z.string().trim().min(3).max(100).default('tok_visa'),
  })
  .default({ type: 'card', token: 'tok_visa' });

export const paymentRequestSchema = z.object({
  orderId: z.string().uuid(),
  customerId: z.string().uuid(),
  amount: z.number().nonnegative().max(1_000_000),
  currency: z.string().length(3).default('USD'),
  paymentMethod: paymentMethodSchema,
});

const listSchema = paginationSchema.extend({
  customerId: z.string().uuid().optional(),
  status: z.enum(['COMPLETED', 'FAILED', 'REFUNDED']).optional(),
});

const chaosSchema = z
  .object({ failureRate: z.number().min(0).max(1).optional(), delayMs: z.number().int().min(0).max(60_000).optional() })
  .refine((value) => value.failureRate !== undefined || value.delayMs !== undefined, 'Provide failureRate and/or delayMs');

/** Phase 5 rate limit: 5 payments per minute per customer (only successful payments count). */
const paymentRateLimiter = createRateLimiter({
  name: 'payment-processing',
  windowMs: 60_000,
  limit: envInt('RATE_LIMIT_PAYMENTS_PER_MINUTE', 5),
  keyGenerator: (req) => String(req.body?.customerId ?? req.header('x-user-id') ?? req.ip),
  skipFailedRequests: true,
});

export function internalRouter(service: PaymentService): Router {
  const router = Router();
  router.use(requireInternal);

  /** Synchronous payment processing, called by the Order Service through a circuit breaker. */
  router.post('/payments', paymentRateLimiter, async (req, res) => {
    const request = paymentRequestSchema.parse(req.body);
    const { payment, replay } = await service.process(request, 'api');
    if (payment.status === 'FAILED') {
      throw new AppError(402, 'PAYMENT_DECLINED', `Payment declined: ${payment.failureReason}`, {
        paymentId: payment.id,
        reason: payment.failureReason,
      });
    }
    if (payment.status === 'REFUNDED') throw new AppError(409, 'PAYMENT_REFUNDED', 'Payment for this order was refunded');
    res.status(replay ? 200 : 201).json(payment);
  });

  router.post('/payments/:orderId/refund', async (req, res) => {
    const orderId = parseUuid(req.params.orderId, 'orderId');
    res.json(await service.refund(orderId));
  });

  return router;
}

export function publicRouter(payments: PaymentRepository, chaos: ChaosController): Router {
  const router = Router();
  router.use(authenticate);

  const assertCanRead = (req: import('express').Request, payment: Payment) => {
    if (!canAccessCustomerResource(req.user!, payment.customerId, 'payments:read:all', 'payments:read:own')) throw forbidden();
  };

  router.get('/', requirePermission('payments:read:own', 'payments:read:all'), async (req, res) => {
    const filter = listSchema.parse(req.query);
    const user = req.user!;
    // customers only ever see their own payments
    const customerId = user.role === 'customer' ? (user.customerId ?? '00000000-0000-0000-0000-000000000000') : filter.customerId;
    const result = await payments.list({ ...filter, customerId });
    res.json({ ...result, limit: filter.limit, offset: filter.offset });
  });

  /** Chaos engineering controls (admin): GET/PUT /payments/chaos */
  router.get('/chaos', requirePermission('system:operate'), (_req, res) => {
    res.json(chaos.current);
  });
  router.put('/chaos', requirePermission('system:operate'), (req, res) => {
    res.json(chaos.update(chaosSchema.parse(req.body)));
  });

  router.get('/order/:orderId', requirePermission('payments:read:own', 'payments:read:all'), async (req, res) => {
    const orderId = parseUuid(req.params.orderId, 'orderId');
    const payment = await payments.findByOrderId(orderId);
    if (!payment) throw notFound('Payment for order', orderId);
    assertCanRead(req, payment);
    res.json(payment);
  });

  router.get('/:id', requirePermission('payments:read:own', 'payments:read:all'), async (req, res) => {
    const id = parseUuid(req.params.id);
    const payment = await payments.findById(id);
    if (!payment) throw notFound('Payment', id);
    assertCanRead(req, payment);
    res.json(payment);
  });

  return router;
}

import { Router } from 'express';
import { z } from 'zod';
import {
  addressSchema,
  authenticate,
  createRateLimiter,
  envInt,
  hasPermission,
  notFound,
  paginationSchema,
  parseUuid,
  requireInternal,
  requirePermission,
  userKey,
} from '@ecom/common';
import { Clients } from './clients';
import { OrderService } from './order-service';
import { ORDER_STATUSES, OrderRepository, toPublicOrder } from './repository';

const createOrderSchema = z.object({
  customerId: z.string().uuid().optional(),
  items: z
    .array(z.object({ productId: z.string().uuid(), quantity: z.number().int().min(1).max(100) }))
    .min(1)
    .max(50),
  shippingAddress: addressSchema.optional(),
  paymentMethod: z
    .object({
      type: z.enum(['card', 'paypal']).default('card'),
      token: z.string().trim().min(3).max(100).default('tok_visa'),
    })
    .default({ type: 'card', token: 'tok_visa' }),
});

const listSchema = paginationSchema.extend({
  status: z.enum(ORDER_STATUSES).optional(),
  customerId: z.string().uuid().optional(),
});

const statusSchema = z.object({ status: z.enum(['SHIPPED', 'DELIVERED']) });
const cancelSchema = z.object({ reason: z.string().trim().min(1).max(500).default('Cancelled by user') });

/** Phase 5 rate limit: 10 orders per minute per user. */
const orderCreationLimiter = createRateLimiter({
  name: 'order-creation',
  windowMs: 60_000,
  limit: envInt('RATE_LIMIT_ORDERS_PER_MINUTE', 10),
  keyGenerator: userKey,
});

export function publicRouter(service: OrderService, orders: OrderRepository): Router {
  const router = Router();
  router.use(authenticate);

  router.post('/', requirePermission('orders:create'), orderCreationLimiter, async (req, res) => {
    const input = createOrderSchema.parse(req.body);
    const result = await service.create(input, req.user!);
    if (result.error) {
      res.status(result.httpStatus).json({ error: result.error, order: result.order, correlationId: req.correlationId });
      return;
    }
    res.status(result.httpStatus).json(result.order);
  });

  router.get('/', requirePermission('orders:read:own', 'orders:read:all'), async (req, res) => {
    const filter = listSchema.parse(req.query);
    const user = req.user!;
    // customers can only list their own orders, staff/admin can list all of them
    const customerId = hasPermission(user, 'orders:read:all')
      ? filter.customerId
      : (user.customerId ?? '00000000-0000-0000-0000-000000000000');
    const result = await orders.list({ ...filter, customerId });
    res.json({ ...result, limit: filter.limit, offset: filter.offset });
  });

  router.get('/:id', requirePermission('orders:read:own', 'orders:read:all'), async (req, res) => {
    const order = await service.get(parseUuid(req.params.id), req.user!);
    res.json(toPublicOrder(order));
  });

  router.get('/:id/history', requirePermission('orders:read:own', 'orders:read:all'), async (req, res) => {
    const order = await service.get(parseUuid(req.params.id), req.user!);
    res.json({ orderId: order.id, history: await orders.history(order.id) });
  });

  router.patch('/:id/status', requirePermission('orders:update_status'), async (req, res) => {
    const { status } = statusSchema.parse(req.body);
    res.json(await service.updateStatus(parseUuid(req.params.id), status));
  });

  router.post('/:id/cancel', requirePermission('orders:cancel:own', 'orders:cancel:any'), async (req, res) => {
    const { reason } = cancelSchema.parse(req.body ?? {});
    res.json(await service.cancel(parseUuid(req.params.id), req.user!, reason));
  });

  router.delete('/:id', requirePermission('orders:delete'), async (req, res) => {
    await service.delete(parseUuid(req.params.id));
    res.status(204).end();
  });

  return router;
}

/** GET /resilience (admin): live circuit breaker states of every downstream dependency. */
export function resilienceRouter(service: OrderService, clients: Clients): Router {
  const router = Router();
  router.get('/', authenticate, requirePermission('system:operate'), (_req, res) => {
    res.json({
      communicationMode: service.mode,
      circuitBreakers: Object.values(clients).map((client) => ({ service: client.serviceName, ...client.circuitStats })),
    });
  });
  return router;
}

/** Service-to-service endpoints (Shipping Service). Not exposed by the gateway. */
export function internalRouter(orders: OrderRepository): Router {
  const router = Router();
  router.use(requireInternal);
  router.get('/orders/:id', async (req, res) => {
    const id = parseUuid(req.params.id);
    const order = await orders.findById(id);
    if (!order) throw notFound('Order', id);
    res.json(toPublicOrder(order));
  });
  return router;
}

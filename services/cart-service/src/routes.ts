import { Request, Router } from 'express';
import { z } from 'zod';
import { authenticate, createCounter, forbidden, logger, requirePermission } from '@ecom/common';
import { CartItem, CartRepository } from './repository';

export const MAX_LINES = 50;
export const MAX_QUANTITY = 100;

const cartOperationsTotal = createCounter({
  name: 'cart_operations_total',
  help: 'Cart operations by type',
  labelNames: ['service', 'operation'] as const,
});

const putCartSchema = z.object({
  items: z
    .array(z.object({ productId: z.string().uuid(), quantity: z.number().int().min(1).max(MAX_QUANTITY) }))
    .max(MAX_LINES),
});

/** Duplicate product lines are merged (quantities summed, capped). */
function normalize(items: CartItem[]): CartItem[] {
  const merged = new Map<string, number>();
  for (const item of items) merged.set(item.productId, Math.min((merged.get(item.productId) ?? 0) + item.quantity, MAX_QUANTITY));
  return [...merged.entries()].map(([productId, quantity]) => ({ productId, quantity }));
}

/** Carts belong to customer profiles: staff/admin accounts have no cart. */
function customerIdOf(req: Request): string {
  const customerId = req.user?.customerId;
  if (!customerId) throw forbidden('Only customer accounts have a cart');
  return customerId;
}

export function cartRouter(carts: CartRepository): Router {
  const router = Router();
  router.use(authenticate, requirePermission('carts:own'));

  router.get('/me', async (req, res) => {
    res.json(await carts.get(customerIdOf(req)));
  });

  /** Replaces the whole cart (the storefront keeps the cart state and syncs it). */
  router.put('/me', async (req, res) => {
    const customerId = customerIdOf(req);
    const { items } = putCartSchema.parse(req.body);
    const cart = await carts.put(customerId, normalize(items));
    cartOperationsTotal.inc({ service: 'cart-service', operation: 'put' });
    logger.info('cart.updated', 'Cart updated', { customerId, lines: cart.items.length });
    res.json(cart);
  });

  router.delete('/me', async (req, res) => {
    const customerId = customerIdOf(req);
    await carts.delete(customerId);
    cartOperationsTotal.inc({ service: 'cart-service', operation: 'clear' });
    logger.info('cart.cleared', 'Cart cleared', { customerId });
    res.status(204).end();
  });

  return router;
}

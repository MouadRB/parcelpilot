import { Request, Response, Router } from 'express';
import { z } from 'zod';
import {
  authenticate,
  conflict,
  createCounter,
  logger,
  notFound,
  paginationSchema,
  parseUuid,
  requireInternal,
  requirePermission,
} from '@ecom/common';
import { InventoryRepository, Product } from './repository';

export const stockOperationsTotal = createCounter({
  name: 'inventory_stock_operations_total',
  help: 'Stock operations by type (reserve, release, commit, adjust, create) and result',
  labelNames: ['operation', 'result'] as const,
});

const productSchema = z.object({
  sku: z.string().trim().min(1).max(64),
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).nullish(),
  price: z.number().nonnegative().max(1_000_000).multipleOf(0.01),
  stock: z.number().int().nonnegative(),
  lowStockThreshold: z.number().int().nonnegative().optional(),
});
const productUpdateSchema = productSchema
  .omit({ stock: true })
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'At least one field is required');
const stockSchema = z
  .object({ set: z.number().int().nonnegative().optional(), delta: z.number().int().optional() })
  .refine((value) => (value.set === undefined) !== (value.delta === undefined), 'Provide exactly one of "set" or "delta"');
const listSchema = paginationSchema.extend({
  search: z.string().trim().max(100).optional(),
  lowStock: z.enum(['true', 'false']).optional(),
});
const reservationSchema = z.object({
  orderId: z.string().uuid(),
  items: z
    .array(z.object({ productId: z.string().uuid(), quantity: z.number().int().min(1).max(1000) }))
    .min(1)
    .max(50),
});

export function publicRouter(inventory: InventoryRepository): Router {
  const router = Router();
  router.use(authenticate);

  router.get('/', requirePermission('products:read'), async (req, res) => {
    const filter = listSchema.parse(req.query);
    const result = await inventory.list({ ...filter, lowStockOnly: filter.lowStock === 'true' });
    res.json({ ...result, limit: filter.limit, offset: filter.offset });
  });

  router.get('/:id', requirePermission('products:read'), async (req, res) => {
    const id = parseUuid(req.params.id);
    const product = await inventory.findById(id);
    if (!product) throw notFound('Product', id);
    res.json(product);
  });

  router.post('/', requirePermission('products:create'), async (req, res) => {
    const input = productSchema.parse(req.body);
    try {
      const product = await inventory.create(input);
      stockOperationsTotal.inc({ operation: 'create', result: 'success' });
      logger.info('product.created', 'Product created', { productId: product.id, sku: product.sku, stock: product.stock });
      res.status(201).json(product);
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw conflict('SKU_ALREADY_EXISTS', `SKU ${input.sku} already exists`);
      throw error;
    }
  });

  const update = async (req: Request, res: Response) => {
    const id = parseUuid(req.params.id);
    const input = productUpdateSchema.parse(req.body);
    const product = await inventory.update(id, input);
    if (!product) throw notFound('Product', id);
    logger.info('product.updated', 'Product updated', { productId: id, fields: Object.keys(input) });
    res.json(product);
  };
  router.put('/:id', requirePermission('products:update'), update);
  router.patch('/:id', requirePermission('products:update'), update);

  router.patch('/:id/stock', requirePermission('products:update'), async (req, res) => {
    const id = parseUuid(req.params.id);
    const change = stockSchema.parse(req.body);
    const product = await inventory.adjustStock(id, change);
    stockOperationsTotal.inc({ operation: 'adjust', result: 'success' });
    logger.info('inventory.stock_adjusted', 'Stock adjusted', { productId: id, ...change, stock: product.stock });
    res.json(product);
  });

  router.delete('/:id', requirePermission('products:delete'), async (req, res) => {
    const id = parseUuid(req.params.id);
    if (!(await inventory.delete(id))) throw notFound('Product', id);
    logger.info('product.deleted', 'Product deleted', { productId: id });
    res.status(204).end();
  });

  return router;
}

const catalogListSchema = paginationSchema.extend({
  limit: z.coerce.number().int().min(1).max(100).default(100),
  search: z.string().trim().max(100).optional(),
});

/** Fields a shopper may see. Internal fields (timestamps) stay private. */
const toCatalogItem = (product: Product) => ({
  id: product.id,
  sku: product.sku,
  name: product.name,
  description: product.description,
  price: product.price,
  stock: product.stock,
  lowStockThreshold: product.lowStockThreshold,
});

/**
 * Public, read-only storefront catalog (no authentication): browsing must not require
 * an account. Routed by the gateway as /api/catalog/*. Writes stay on /products (staff).
 */
export function catalogRouter(inventory: InventoryRepository): Router {
  const router = Router();

  router.get('/products', async (req, res) => {
    const filter = catalogListSchema.parse(req.query);
    const result = await inventory.list(filter);
    res.json({ data: result.data.map(toCatalogItem), total: result.total, limit: filter.limit, offset: filter.offset });
  });

  router.get('/products/:id', async (req, res) => {
    const id = parseUuid(req.params.id);
    const product = await inventory.findById(id);
    if (!product) throw notFound('Product', id);
    res.json(toCatalogItem(product));
  });

  return router;
}

/** Service-to-service endpoints used by the Order Service. Not exposed by the gateway. */
export function internalRouter(inventory: InventoryRepository): Router {
  const router = Router();
  router.use(requireInternal);

  router.post('/reservations', async (req, res) => {
    const input = reservationSchema.parse(req.body);
    try {
      const { reservation, created } = await inventory.reserve(input.orderId, input.items);
      stockOperationsTotal.inc({ operation: 'reserve', result: 'success' });
      logger.info('inventory.reserved', created ? 'Stock reserved for order' : 'Reservation already exists (idempotent replay)', {
        orderId: input.orderId,
        totalAmount: reservation.totalAmount,
        items: reservation.items.length,
      });
      res.status(created ? 201 : 200).json(reservation);
    } catch (error) {
      const code = (error as { code?: string }).code;
      stockOperationsTotal.inc({ operation: 'reserve', result: code === 'INSUFFICIENT_STOCK' ? 'insufficient_stock' : 'error' });
      if (code === 'INSUFFICIENT_STOCK') {
        logger.warn('inventory.insufficient_stock', 'Reservation rejected: insufficient stock', {
          orderId: input.orderId,
          details: JSON.stringify((error as { details?: unknown }).details),
        });
      }
      throw error;
    }
  });

  router.get('/reservations/:orderId', async (req, res) => {
    const orderId = parseUuid(req.params.orderId, 'orderId');
    const reservation = await inventory.findReservation(orderId);
    if (!reservation) throw notFound('Reservation for order', orderId);
    res.json(reservation);
  });

  router.post('/reservations/:orderId/release', async (req, res) => {
    const orderId = parseUuid(req.params.orderId, 'orderId');
    const { reservation, changed } = await inventory.release(orderId);
    stockOperationsTotal.inc({ operation: 'release', result: 'success' });
    logger.info('inventory.released', changed ? 'Reserved stock released' : 'Reservation already released', { orderId });
    res.json(reservation);
  });

  router.post('/reservations/:orderId/commit', async (req, res) => {
    const orderId = parseUuid(req.params.orderId, 'orderId');
    const reservation = await inventory.commit(orderId);
    stockOperationsTotal.inc({ operation: 'commit', result: 'success' });
    logger.info('inventory.committed', 'Reservation committed', { orderId });
    res.json(reservation);
  });

  return router;
}

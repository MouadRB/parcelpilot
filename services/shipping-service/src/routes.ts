import { Request, Router } from 'express';
import { z } from 'zod';
import {
  addressSchema,
  authenticate,
  canAccessCustomerResource,
  forbidden,
  notFound,
  paginationSchema,
  parseUuid,
  requireInternal,
  requirePermission,
} from '@ecom/common';
import { SHIPMENT_STATUSES, Shipment, ShipmentRepository } from './repository';
import { ShippingService } from './shipping';

const createShipmentSchema = z.object({
  orderId: z.string().uuid(),
  customerId: z.string().uuid(),
  address: addressSchema,
  items: z
    .array(z.object({ productId: z.string().uuid(), name: z.string().nullable().default(null), quantity: z.number().int().min(1) }))
    .min(1),
});
const listSchema = paginationSchema.extend({
  customerId: z.string().uuid().optional(),
  status: z.enum(SHIPMENT_STATUSES).optional(),
});
const statusSchema = z.object({ status: z.enum(['IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED']) });

export function internalRouter(service: ShippingService): Router {
  const router = Router();
  router.use(requireInternal);

  /** Synchronous shipment creation (sync orchestration mode). */
  router.post('/shipments', async (req, res) => {
    const input = createShipmentSchema.parse(req.body);
    const { shipment, created } = await service.create(input, 'api');
    res.status(created ? 201 : 200).json(shipment);
  });

  return router;
}

export function publicRouter(service: ShippingService, shipments: ShipmentRepository): Router {
  const router = Router();
  router.use(authenticate);

  const assertCanRead = (req: Request, shipment: Shipment) => {
    if (!canAccessCustomerResource(req.user!, shipment.customerId, 'shipments:read:all', 'shipments:read:own')) throw forbidden();
  };

  router.get('/', requirePermission('shipments:read:own', 'shipments:read:all'), async (req, res) => {
    const filter = listSchema.parse(req.query);
    const user = req.user!;
    const customerId = user.role === 'customer' ? (user.customerId ?? '00000000-0000-0000-0000-000000000000') : filter.customerId;
    const result = await shipments.list({ ...filter, customerId });
    res.json({ ...result, limit: filter.limit, offset: filter.offset });
  });

  router.get('/order/:orderId', requirePermission('shipments:read:own', 'shipments:read:all'), async (req, res) => {
    const orderId = parseUuid(req.params.orderId, 'orderId');
    const shipment = await shipments.findByOrderId(orderId);
    if (!shipment) throw notFound('Shipment for order', orderId);
    assertCanRead(req, shipment);
    res.json(shipment);
  });

  router.get('/:id', requirePermission('shipments:read:own', 'shipments:read:all'), async (req, res) => {
    const id = parseUuid(req.params.id);
    const shipment = await shipments.findById(id);
    if (!shipment) throw notFound('Shipment', id);
    assertCanRead(req, shipment);
    res.json(shipment);
  });

  router.patch('/:id/status', requirePermission('shipments:update_status'), async (req, res) => {
    const { status } = statusSchema.parse(req.body);
    res.json(await service.updateStatus(parseUuid(req.params.id), status));
  });

  return router;
}

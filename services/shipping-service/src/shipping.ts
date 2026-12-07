import {
  Address,
  Database,
  NonRetryableError,
  Outbox,
  SERVICE_NAME,
  ServiceClient,
  UpstreamError,
  conflict,
  createCounter,
  logger,
  notFound,
} from '@ecom/common';
import { Shipment, ShipmentItem, ShipmentRepository, ShipmentStatus } from './repository';

export const shipmentsCreatedTotal = createCounter({
  name: 'shipments_created_total',
  help: 'Shipments created, by trigger (api = REST call, event = payment.completed, queue = deferred request)',
  labelNames: ['service', 'trigger'] as const,
});
const shipmentStatusChangesTotal = createCounter({
  name: 'shipment_status_changes_total',
  help: 'Shipment status changes',
  labelNames: ['service', 'status'] as const,
});

/** Allowed predecessors for each status. */
const TRANSITIONS: Record<ShipmentStatus, ShipmentStatus[]> = {
  CREATED: [],
  IN_TRANSIT: ['CREATED'],
  OUT_FOR_DELIVERY: ['CREATED', 'IN_TRANSIT'],
  DELIVERED: ['CREATED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY'],
  // only through order cancellation
  CANCELLED: [],
};

const createdEvent = (shipment: Shipment) => ({
  shipmentId: shipment.id,
  orderId: shipment.orderId,
  customerId: shipment.customerId,
  carrier: shipment.carrier,
  trackingNumber: shipment.trackingNumber,
  estimatedDelivery: shipment.estimatedDelivery,
});

interface OrderDto {
  id: string;
  customerId: string;
  status: string;
  shippingAddress: Address;
  items: Array<{ productId: string; productName: string | null; quantity: number }>;
}

export class ShippingService {
  constructor(
    private readonly db: Database,
    private readonly shipments: ShipmentRepository,
    private readonly outbox: Outbox,
    private readonly orders: ServiceClient,
  ) {}

  /** Idempotent per order: creating twice returns the existing shipment. */
  async create(
    input: { orderId: string; customerId: string; address: Address; items: ShipmentItem[] },
    trigger: 'api' | 'event' | 'queue',
  ): Promise<{ shipment: Shipment; created: boolean }> {
    const inserted = await this.db.transaction(async (client) => {
      await this.shipments.lockOrder(client, input.orderId);
      if (await this.shipments.isCancelled(client, input.orderId)) {
        throw conflict('ORDER_CANCELLED', `Order ${input.orderId} was cancelled: no shipment`);
      }
      const shipment = await this.shipments.insertIfAbsent(client, input);
      if (shipment) await this.outbox.addEvent(client, 'shipment.created', createdEvent(shipment));
      return shipment;
    });
    if (!inserted) {
      const existing = await this.shipments.findByOrderId(input.orderId);
      if (!existing) throw new Error('Shipment vanished after conflict');
      return { shipment: existing, created: false };
    }
    this.outbox.flush();
    shipmentsCreatedTotal.inc({ service: SERVICE_NAME, trigger });
    logger.info('shipment.created', 'Shipment created', {
      orderId: inserted.orderId,
      customerId: inserted.customerId,
      shipmentId: inserted.id,
      trackingNumber: inserted.trackingNumber,
      carrier: inserted.carrier,
      trigger,
    });
    return { shipment: inserted, created: true };
  }

  /**
   * Asynchronous path: triggered by payment.completed (hybrid mode) or by a
   * deferred shipping request. Fetches the order details over REST (hybrid example).
   */
  async createForOrder(orderId: string, trigger: 'event' | 'queue'): Promise<void> {
    const existing = await this.shipments.findByOrderId(orderId);
    if (existing) {
      // An explicit request (Order Service fallback or reconciler) for an order that
      // already ships means the Order Service missed shipment.created: send it again
      // (the order transition and the notification are idempotent).
      if (trigger === 'queue' && existing.status !== 'CANCELLED') await this.reemitCreated(existing);
      return;
    }
    let order: OrderDto;
    try {
      order = await this.orders.get<OrderDto>(`/internal/orders/${orderId}`);
    } catch (error) {
      if (error instanceof UpstreamError && error.statusCode === 404) throw new NonRetryableError(`Order ${orderId} not found`);
      throw error; // order service unavailable: retried later
    }
    if (!['PAID', 'PENDING', 'PENDING_PAYMENT'].includes(order.status)) {
      logger.info('shipment.skipped', `Order is ${order.status}: no shipment created`, { orderId, orderStatus: order.status });
      return;
    }
    try {
      await this.create(
      {
        orderId: order.id,
        customerId: order.customerId,
        address: order.shippingAddress,
          items: order.items.map((item) => ({ productId: item.productId, name: item.productName, quantity: item.quantity })),
        },
        trigger,
      );
    } catch (error) {
      if ((error as { code?: string }).code !== 'ORDER_CANCELLED') throw error;
      logger.info('shipment.skipped', 'Order was cancelled: no shipment created', { orderId });
    }
  }

  private async reemitCreated(shipment: Shipment): Promise<void> {
    await this.db.transaction((client) => this.outbox.addEvent(client, 'shipment.created', createdEvent(shipment)));
    this.outbox.flush();
    logger.info('shipment.reemitted', 'Shipment already exists: shipment.created sent again', {
      orderId: shipment.orderId,
      shipmentId: shipment.id,
    });
  }

  /** order.cancelled: compensation, cancels the shipment if it has not been dispatched. */
  async cancelForOrder(orderId: string): Promise<void> {
    const cancelled = await this.db.transaction(async (client) => {
      await this.shipments.lockOrder(client, orderId);
      const shipment = await this.shipments.cancelForOrder(client, orderId);
      if (shipment) {
        await this.outbox.addEvent(client, 'shipment.cancelled', {
          shipmentId: shipment.id,
          orderId: shipment.orderId,
          customerId: shipment.customerId,
          trackingNumber: shipment.trackingNumber,
        });
      }
      return shipment;
    });
    if (cancelled) {
      this.outbox.flush();
      shipmentStatusChangesTotal.inc({ service: SERVICE_NAME, status: 'CANCELLED' });
      logger.info('shipment.cancelled', 'Shipment cancelled because the order was cancelled', { orderId, shipmentId: cancelled.id });
    } else {
      logger.info('shipment.cancel.noop', 'No pending shipment to cancel for this order', { orderId });
    }
  }

  async updateStatus(id: string, status: ShipmentStatus): Promise<Shipment> {
    const allowedFrom = TRANSITIONS[status];
    const updated = await this.db.transaction(async (client) => {
      const shipment = await this.shipments.updateStatus(client, id, allowedFrom, status);
      if (shipment) {
        await this.outbox.addEvent(client, status === 'DELIVERED' ? 'shipment.delivered' : 'shipment.status_changed', {
          shipmentId: shipment.id,
          orderId: shipment.orderId,
          customerId: shipment.customerId,
          shipmentStatus: shipment.status,
          trackingNumber: shipment.trackingNumber,
        });
      }
      return shipment;
    });
    if (!updated) {
      const existing = await this.shipments.findById(id);
      if (!existing) throw notFound('Shipment', id);
      throw conflict('INVALID_TRANSITION', `Cannot change shipment status from ${existing.status} to ${status}`);
    }
    this.outbox.flush();
    shipmentStatusChangesTotal.inc({ service: SERVICE_NAME, status });
    logger.info('shipment.status_changed', `Shipment ${status}`, { shipmentId: id, orderId: updated.orderId, shipmentStatus: status });
    return updated;
  }
}

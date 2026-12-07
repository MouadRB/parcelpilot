import crypto from 'node:crypto';
import NodeCache from 'node-cache';
import {
  Address,
  AuthUser,
  CommunicationMode,
  Database,
  NonRetryableError,
  Outbox,
  SERVICE_NAME,
  UpstreamError,
  canAccessCustomerResource,
  conflict,
  fallbackExecutionsTotal,
  forbidden,
  logger,
  notFound,
  serviceUnavailable,
  unprocessable,
} from '@ecom/common';
import { Clients } from './clients';
import { orderItemsSoldTotal, orderValueTotal, ordersCancelledTotal, ordersCreatedTotal, ordersFailedTotal } from './metrics';
import { Order, OrderRepository, OrderStatus, OrderWithPaymentMethod, PaymentMethod, toPublicOrder } from './repository';

export const PAYMENT_REQUESTS_QUEUE = 'payment.requests';
export const NOTIFICATION_REQUESTS_QUEUE = 'notification.requests';
export const SHIPPING_REQUESTS_QUEUE = 'shipping.requests';

interface CustomerDto {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  address: Address | null;
}

interface ReservationDto {
  orderId: string;
  items: Array<{ productId: string; sku: string; name: string; unitPrice: number; quantity: number }>;
  totalAmount: number;
}

interface PaymentDto {
  id: string;
  status: string;
}

interface ShipmentDto {
  id: string;
  trackingNumber: string;
  carrier: string;
  estimatedDelivery: string;
}

export interface CreateOrderInput {
  customerId?: string;
  items: Array<{ productId: string; quantity: number }>;
  shippingAddress?: Address;
  paymentMethod: PaymentMethod;
}

export interface CreateOrderResult {
  order: Order;
  httpStatus: number;
  error?: { code: string; message: string; details?: unknown };
}

export type NotificationType =
  | 'ORDER_PLACED'
  | 'PAYMENT_COMPLETED'
  | 'PAYMENT_PENDING'
  | 'PAYMENT_FAILED'
  | 'ORDER_SHIPPED'
  | 'ORDER_DELIVERED'
  | 'ORDER_CANCELLED'
  | 'ORDER_FAILED';

/** Staff can move orders forward manually (e.g. when a carrier confirms a delivery by phone). */
const MANUAL_TRANSITIONS: Partial<Record<OrderStatus, OrderStatus[]>> = {
  SHIPPED: ['PAID'],
  DELIVERED: ['SHIPPED'],
};

export class OrderService {
  /** Phase 5 fallback for the Customer Service: last known customer data. */
  private readonly customerCache: NodeCache;

  constructor(
    private readonly db: Database,
    private readonly orders: OrderRepository,
    private readonly outbox: Outbox,
    private readonly clients: Clients,
    readonly mode: CommunicationMode,
    customerCacheTtlSeconds: number,
    /** A PAID order without shipment after this delay gets its shipment re-requested. */
    private readonly shipmentRecoveryAfterSeconds = 300,
  ) {
    this.customerCache = new NodeCache({ stdTTL: customerCacheTtlSeconds, useClones: true });
  }

  // =================================================================== create
  /**
   * Order placement.
   *
   *  1. Customer Service  (REST, 3s)  validate customer       fallback: cached customer
   *  2. Inventory Service (REST, 3s)  reserve stock + prices  no fallback (critical)
   *  3. Payment Service   (REST, 5s, circuit breaker)         fallback: queue payment, PENDING_PAYMENT
   *  4. sync mode:   Shipping (REST, 5s) + Notification (REST, 10s), fallbacks: queues
   *     hybrid mode: Shipping/Notification react to RabbitMQ events
   */
  async create(input: CreateOrderInput, user: AuthUser): Promise<CreateOrderResult> {
    const customerId = this.resolveCustomerId(input.customerId, user);
    const customer = await this.getCustomer(customerId);
    const shippingAddress = input.shippingAddress ?? customer.address;
    if (!shippingAddress) {
      throw unprocessable('SHIPPING_ADDRESS_REQUIRED', 'No shipping address given and the customer has no address on file');
    }

    const order = await this.orders.insert({
      id: crypto.randomUUID(),
      customerId,
      shippingAddress,
      paymentMethod: input.paymentMethod,
      currency: 'USD',
      createdBy: user.id,
      items: mergeItems(input.items),
    });
    const meta = { orderId: order.id, customerId };
    logger.info('order.received', 'Order received', { ...meta, items: order.items.length });

    // ---- 2. reserve stock
    let reservation: ReservationDto;
    try {
      reservation = await this.clients.inventory.post<ReservationDto>('/internal/reservations', {
        orderId: order.id,
        items: order.items.map((item) => ({ productId: item.productId, quantity: item.quantity })),
      });
    } catch (error) {
      return this.handleReservationFailure(order, error);
    }
    await this.orders.applyPricing(
      order.id,
      reservation.items.map((item) => ({ productId: item.productId, name: item.name, sku: item.sku, unitPrice: item.unitPrice })),
      reservation.totalAmount,
    );
    const priced = (await this.orders.findById(order.id))!;
    logger.info('order.stock_reserved', 'Stock reserved', { ...meta, totalAmount: priced.totalAmount });
    if (this.mode === 'hybrid') await this.publish('order.created', this.eventData(priced));

    // ---- 3. payment (circuit breaker + retry + timeout)
    return this.chargeAndComplete(priced);
  }

  private async chargeAndComplete(order: OrderWithPaymentMethod): Promise<CreateOrderResult> {
    const orderId = order.id;
    const meta = { orderId, customerId: order.customerId, amount: order.totalAmount };
    let payment: PaymentDto;
    try {
      payment = await this.clients.payments.post<PaymentDto>('/internal/payments', this.paymentRequest(order));
    } catch (error) {
      if (!(error instanceof UpstreamError)) throw error;
      if (error.kind === 'client') return this.handlePaymentRejected(order, error);
      return this.deferPayment(order, error);
    }

    // a concurrent shipment.created event may already have moved the order forward
    const paid =
      (await this.orders.transition(orderId, ['PENDING'], 'PAID', { paymentId: payment.id }, 'Payment completed')) ??
      (await this.updateAndReload(orderId, { paymentId: payment.id }));
    logger.info('order.paid', 'Order paid', { ...meta, paymentId: payment.id });
    ordersCreatedTotal.inc({ service: SERVICE_NAME, status: 'PAID' });
    this.recordSale(paid);
    void this.commitInventory(paid);

    if (this.mode === 'sync') {
      const shipped = await this.shipAndNotifySync(paid);
      return { order: toPublicOrder(shipped), httpStatus: 201 };
    }
    return { order: toPublicOrder(paid), httpStatus: 201 };
  }

  private async handleReservationFailure(order: OrderWithPaymentMethod, error: unknown): Promise<CreateOrderResult> {
    if (!(error instanceof UpstreamError)) throw error;
    const meta = { orderId: order.id, customerId: order.customerId };
    if (error.kind === 'client') {
      const code = error.errorCode ?? 'RESERVATION_REJECTED';
      const message =
        code === 'INSUFFICIENT_STOCK'
          ? 'Not enough stock for some products'
          : code === 'PRODUCT_NOT_FOUND'
            ? 'Some products do not exist'
            : 'Stock reservation was rejected';
      const failed = await this.failOrder(order, 'FAILED', code, message, 'NONE');
      logger.error('order.failed', `Order failed: ${message}`, { ...meta, failureCode: code, details: JSON.stringify(error.errorDetails) });
      return {
        order: failed,
        httpStatus: code === 'INSUFFICIENT_STOCK' ? 409 : 422,
        error: { code, message, details: error.errorDetails },
      };
    }
    // timeout / 5xx: the reservation may exist, release it later to be safe
    const failed = await this.failOrder(order, 'FAILED', 'INVENTORY_UNAVAILABLE', 'Inventory service is unavailable', 'UNKNOWN');
    logger.error('order.failed', 'Order failed: inventory service unavailable', { ...meta, failureCode: 'INVENTORY_UNAVAILABLE', error });
    void this.releaseInventory(failed);
    return {
      order: failed,
      httpStatus: 503,
      error: { code: 'INVENTORY_UNAVAILABLE', message: 'Inventory service is unavailable, please retry later' },
    };
  }

  private async handlePaymentRejected(order: OrderWithPaymentMethod, error: UpstreamError): Promise<CreateOrderResult> {
    const code = error.statusCode === 429 ? 'PAYMENT_RATE_LIMITED' : (error.errorCode ?? 'PAYMENT_DECLINED');
    const message = error.statusCode === 429 ? 'Too many payments, please retry in a minute' : 'Payment was declined';
    const failed = await this.failOrder(order, 'PAYMENT_FAILED', code, message);
    logger.warn('order.payment_failed', `Payment rejected: ${code}`, { orderId: order.id, customerId: order.customerId, failureCode: code });
    void this.releaseInventory(failed);
    if (this.mode === 'sync') void this.notify('PAYMENT_FAILED', failed, { reason: code });
    return {
      order: failed,
      httpStatus: error.statusCode === 429 ? 429 : 402,
      error: { code, message, details: error.errorDetails },
    };
  }

  /** Phase 5 - Scenario A: Payment Service down -> queue the payment, order PENDING_PAYMENT. */
  private async deferPayment(order: OrderWithPaymentMethod, error: UpstreamError): Promise<CreateOrderResult> {
    const pending = await this.db.transaction(async (client) => {
      const updated = await this.orders.transition(
        order.id,
        ['PENDING'],
        'PENDING_PAYMENT',
        {},
        `Payment deferred: ${error.kind}`,
        client,
      );
      if (!updated) return null;
      await this.outbox.addToQueue(client, PAYMENT_REQUESTS_QUEUE, 'payment.requested', this.paymentRequest(order));
      if (this.mode === 'hybrid') await this.outbox.addEvent(client, 'order.payment_pending', this.eventData(updated));
      return updated;
    });
    if (!pending) return { order: toPublicOrder((await this.orders.findById(order.id))!), httpStatus: 200 };
    this.outbox.flush();

    fallbackExecutionsTotal.inc({ source: SERVICE_NAME, service: 'payment-service', fallback: 'queue_payment' });
    ordersCreatedTotal.inc({ service: SERVICE_NAME, status: 'PENDING_PAYMENT' });
    logger.warn('fallback.payment_queued', 'Payment service unavailable: payment queued for later processing', {
      orderId: order.id,
      customerId: order.customerId,
      reason: error.kind,
      circuitState: this.clients.payments.circuitState,
    });
    if (this.mode === 'sync') void this.notify('PAYMENT_PENDING', pending);
    return { order: toPublicOrder(pending), httpStatus: 202 };
  }

  /** Synchronous orchestration (solution A): Shipping then Notification over REST. */
  private async shipAndNotifySync(order: OrderWithPaymentMethod): Promise<OrderWithPaymentMethod> {
    void this.notify('PAYMENT_COMPLETED', order);
    try {
      const shipment = await this.clients.shipping.post<ShipmentDto>('/internal/shipments', {
        orderId: order.id,
        customerId: order.customerId,
        address: order.shippingAddress,
        items: order.items.map((item) => ({ productId: item.productId, name: item.productName, quantity: item.quantity })),
      });
      const shipped =
        (await this.orders.transition(
          order.id,
          ['PAID'],
          'SHIPPED',
          { shipmentId: shipment.id, trackingNumber: shipment.trackingNumber },
          'Shipment created',
        )) ?? order;
      logger.info('order.shipped', 'Shipment created', { orderId: order.id, shipmentId: shipment.id, trackingNumber: shipment.trackingNumber });
      void this.notify('ORDER_SHIPPED', shipped, { trackingNumber: shipment.trackingNumber, carrier: shipment.carrier });
      return shipped;
    } catch (error) {
      if (error instanceof UpstreamError && error.unavailable) {
        await this.db.transaction((client) =>
          this.outbox.addToQueue(client, SHIPPING_REQUESTS_QUEUE, 'shipment.requested', { orderId: order.id }),
        );
        this.outbox.flush();
        fallbackExecutionsTotal.inc({ source: SERVICE_NAME, service: 'shipping-service', fallback: 'queue_shipment' });
        logger.warn('fallback.shipment_queued', 'Shipping service unavailable: shipment request queued', { orderId: order.id });
      } else {
        logger.error('order.shipment.failed', 'Shipment creation was rejected', { orderId: order.id, error });
      }
      return order;
    }
  }

  // ================================================================== queries
  async get(id: string, user: AuthUser): Promise<OrderWithPaymentMethod> {
    const order = await this.orders.findById(id);
    if (!order) throw notFound('Order', id);
    if (!canAccessCustomerResource(user, order.customerId, 'orders:read:all', 'orders:read:own')) throw notFound('Order', id);
    return order;
  }

  // ================================================================== commands
  /**
   * Cancellation: the order is claimed first (atomic PAID/PENDING_PAYMENT -> CANCELLED),
   * so a concurrent shipment event can no longer move it forward. Compensations
   * (refund, stock release, shipment cancellation via order.cancelled) follow and
   * are retried by the reconciler if a dependency is down.
   */
  async cancel(id: string, user: AuthUser, reason: string): Promise<Order> {
    const order = await this.orders.findById(id);
    if (!order || !canAccessCustomerResource(user, order.customerId, 'orders:read:all', 'orders:read:own')) throw notFound('Order', id);
    if (!canAccessCustomerResource(user, order.customerId, 'orders:cancel:any', 'orders:cancel:own')) throw forbidden();
    if (order.status === 'CANCELLED') return toPublicOrder(order);

    const cancelled = await this.db.transaction(async (client) => {
      const updated = await this.orders.transition(
        order.id,
        ['PAID', 'PENDING_PAYMENT'],
        'CANCELLED',
        (current) => ({
          failureCode: 'CANCELLED',
          failureReason: reason,
          // PAID: refund now. PENDING_PAYMENT: refunded if the deferred payment completes later.
          ...(current === 'PAID' ? { refundStatus: 'PENDING' as const } : {}),
        }),
        reason,
        client,
      );
      if (updated) await this.outbox.addEvent(client, 'order.cancelled', { ...this.eventData(updated), reason });
      return { updated };
    });
    if (!cancelled.updated) {
      const status = (await this.orders.findById(order.id))?.status ?? order.status;
      throw conflict('ORDER_NOT_CANCELLABLE', `An order in status ${status} cannot be cancelled`);
    }
    this.outbox.flush();
    ordersCancelledTotal.inc({ service: SERVICE_NAME });
    logger.info('order.cancelled', 'Order cancelled', { orderId: order.id, customerId: order.customerId, reason });

    if (cancelled.updated.refundStatus === 'PENDING') await this.refund(cancelled.updated);
    await this.releaseInventory(cancelled.updated);
    return toPublicOrder((await this.orders.findById(order.id))!);
  }

  /** Refunds the payment of a cancelled order; on failure the reconciler retries later. */
  private async refund(order: Order): Promise<boolean> {
    try {
      await this.clients.payments.post(`/internal/payments/${order.id}/refund`);
      await this.orders.update(order.id, { refundStatus: 'DONE' });
      logger.info('order.refunded', 'Payment refunded', { orderId: order.id, customerId: order.customerId });
      return true;
    } catch (error) {
      if (error instanceof UpstreamError && error.statusCode === 404) {
        await this.orders.update(order.id, { refundStatus: 'NONE' });
        return true;
      }
      if (error instanceof UpstreamError && error.kind === 'client') {
        // e.g. the payment failed: nothing to refund, needs a human check if unexpected
        await this.orders.update(order.id, { refundStatus: 'NONE' });
        logger.error('order.refund.rejected', 'Refund was rejected by the payment service', { orderId: order.id, error });
        return false;
      }
      logger.warn('order.refund.deferred', 'Payment service unavailable: refund will be retried', { orderId: order.id, error });
      return false;
    }
  }

  async updateStatus(id: string, status: OrderStatus): Promise<Order> {
    const from = MANUAL_TRANSITIONS[status];
    if (!from) throw unprocessable('INVALID_STATUS', `Status ${status} cannot be set manually`);
    const updated = await this.orders.transition(id, from, status, {}, 'Updated by staff');
    if (!updated) {
      const order = await this.orders.findById(id);
      if (!order) throw notFound('Order', id);
      throw conflict('INVALID_TRANSITION', `Cannot change status from ${order.status} to ${status}`);
    }
    logger.info('order.status_updated', `Order status set to ${status}`, { orderId: id, orderStatus: status });
    if (this.mode === 'sync' && status === 'DELIVERED') void this.notify('ORDER_DELIVERED', updated);
    return toPublicOrder(updated);
  }

  async delete(id: string): Promise<void> {
    const order = await this.orders.findById(id);
    if (!order) throw notFound('Order', id);
    if (!['FAILED', 'PAYMENT_FAILED', 'CANCELLED', 'DELIVERED'].includes(order.status)) {
      throw conflict('ORDER_ACTIVE', 'Only finished orders can be deleted');
    }
    if (order.inventoryStatus === 'RESERVED' || order.inventoryStatus === 'UNKNOWN') {
      throw conflict('ORDER_RECONCILING', 'Stock for this order is still being released, retry shortly');
    }
    await this.orders.delete(id);
    logger.info('order.deleted', 'Order deleted', { orderId: id });
  }

  // ============================================================ event handlers
  /** payment.completed: resumes orders waiting for a deferred payment. */
  async onPaymentCompleted(data: { orderId: string; paymentId: string }): Promise<void> {
    const order = await this.orders.findById(data.orderId);
    if (!order) throw new NonRetryableError(`Unknown order ${data.orderId}`);

    if (order.status === 'CANCELLED') {
      // the deferred payment went through after the customer cancelled: refund it
      if (order.refundStatus === 'DONE') return;
      await this.orders.update(order.id, { refundStatus: 'PENDING', paymentId: data.paymentId });
      logger.warn('order.refund_after_cancel', 'Payment completed for a cancelled order: refunding', { orderId: order.id });
      await this.refund(order);
      return;
    }
    if (order.status === 'PENDING_PAYMENT') {
      const paid = await this.orders.transition(order.id, ['PENDING_PAYMENT'], 'PAID', { paymentId: data.paymentId }, 'Deferred payment completed');
      if (!paid) return;
      logger.info('order.paid', 'Deferred payment completed', { orderId: order.id, paymentId: data.paymentId });
      this.recordSale(paid);
      void this.commitInventory(paid);
      if (this.mode === 'sync') await this.shipAndNotifySync(paid);
      return;
    }
    if (!order.paymentId && (order.status === 'SHIPPED' || order.status === 'DELIVERED')) {
      // hybrid race: the shipment event was processed before this one
      await this.orders.update(order.id, { paymentId: data.paymentId });
      this.recordSale(order);
      void this.commitInventory(order);
    }
    // otherwise already handled by the synchronous flow
  }

  /** payment.failed: a deferred payment was declined. */
  async onPaymentFailed(data: { orderId: string; reason?: string | null }): Promise<void> {
    const order = await this.orders.findById(data.orderId);
    if (!order) throw new NonRetryableError(`Unknown order ${data.orderId}`);
    if (order.status !== 'PENDING_PAYMENT') return;
    const failed = await this.failOrder(order, 'PAYMENT_FAILED', data.reason ?? 'PAYMENT_DECLINED', 'Deferred payment was declined');
    logger.warn('order.payment_failed', 'Deferred payment declined', { orderId: order.id, failureCode: data.reason });
    await this.releaseInventory(failed);
    if (this.mode === 'sync') void this.notify('PAYMENT_FAILED', failed, { reason: data.reason });
  }

  /** shipment.created: the Shipping Service started the delivery. */
  async onShipmentCreated(data: { orderId: string; shipmentId: string; trackingNumber: string; carrier?: string }): Promise<void> {
    const shipped = await this.orders.transition(
      data.orderId,
      ['PENDING', 'PENDING_PAYMENT', 'PAID'],
      'SHIPPED',
      { shipmentId: data.shipmentId, trackingNumber: data.trackingNumber },
      'Shipment created',
    );
    if (!shipped) return;
    logger.info('order.shipped', 'Order shipped', { orderId: data.orderId, shipmentId: data.shipmentId });
    if (this.mode === 'sync') void this.notify('ORDER_SHIPPED', shipped, { trackingNumber: data.trackingNumber, carrier: data.carrier });
  }

  /** shipment.delivered */
  async onShipmentDelivered(data: { orderId: string }): Promise<void> {
    const delivered = await this.orders.transition(data.orderId, ['SHIPPED', 'PAID'], 'DELIVERED', {}, 'Shipment delivered');
    if (delivered) logger.info('order.delivered', 'Order delivered', { orderId: data.orderId });
  }

  // ============================================================ reconciliation
  /** Periodic safety net for compensations that could not run immediately. */
  async reconcile(): Promise<void> {
    for (const order of await this.orders.findNeedingInventoryRelease()) {
      await this.releaseInventory(order);
    }
    for (const order of await this.orders.findNeedingRefund()) {
      await this.refund(order);
    }
    for (const order of await this.orders.findStalePending(300)) {
      if (order.inventoryStatus === 'RESERVED') {
        logger.warn('order.recovered', 'Order stuck in PENDING: deferring its payment', { orderId: order.id });
        await this.deferPayment(order, new UpstreamError('payment-service', 'network', 'Recovered after interruption'));
      } else {
        const failed = await this.failOrder(order, 'FAILED', 'PROCESSING_INTERRUPTED', 'Order processing was interrupted', 'UNKNOWN');
        await this.releaseInventory(failed);
      }
    }
    for (const order of await this.orders.findUnshipped(this.shipmentRecoveryAfterSeconds)) {
      await this.requestShipment(order);
    }
  }

  /**
   * Safety net for paid orders that never shipped: in hybrid mode the shipment is
   * created from the payment.completed event, and that message is dead-lettered if
   * the Shipping Service cannot fetch the order (Order Service down) for too long.
   * The request is idempotent on the Shipping side (one shipment per order, and an
   * existing shipment re-emits shipment.created so this order catches up).
   */
  private async requestShipment(order: Order): Promise<void> {
    const requested = await this.db.transaction(async (client) => {
      if (!(await this.orders.markShipmentRequested(order.id, this.shipmentRecoveryAfterSeconds, client))) return false;
      await this.outbox.addToQueue(client, SHIPPING_REQUESTS_QUEUE, 'shipment.requested', { orderId: order.id });
      return true;
    });
    if (!requested) return;
    this.outbox.flush();
    logger.warn('order.shipment_rerequested', 'Paid order has no shipment: shipment re-requested', {
      orderId: order.id,
      customerId: order.customerId,
    });
  }

  // ================================================================== helpers
  private resolveCustomerId(requested: string | undefined, user: AuthUser): string {
    if (user.role === 'customer') {
      if (!user.customerId) throw forbidden('Your account has no customer profile');
      if (requested && requested !== user.customerId) throw forbidden('Customers can only order for themselves');
      return user.customerId;
    }
    if (!requested) throw unprocessable('CUSTOMER_ID_REQUIRED', 'customerId is required when ordering on behalf of a customer');
    return requested;
  }

  /** Phase 5 - Scenario C: Customer Service down -> use cached customer data. */
  private async getCustomer(customerId: string): Promise<CustomerDto> {
    try {
      const customer = await this.clients.customers.get<CustomerDto>(`/internal/customers/${customerId}`);
      this.customerCache.set(customerId, customer);
      return customer;
    } catch (error) {
      if (!(error instanceof UpstreamError)) throw error;
      if (error.kind === 'client') {
        if (error.statusCode === 404) throw unprocessable('CUSTOMER_NOT_FOUND', `Customer ${customerId} does not exist`);
        throw unprocessable('CUSTOMER_INVALID', 'Customer could not be validated');
      }
      const cached = this.customerCache.get<CustomerDto>(customerId);
      if (cached) {
        fallbackExecutionsTotal.inc({ source: SERVICE_NAME, service: 'customer-service', fallback: 'cached_customer' });
        logger.warn('fallback.customer_cache', 'Customer service unavailable: using cached customer data', {
          customerId,
          reason: error.kind,
        });
        return cached;
      }
      throw serviceUnavailable('CUSTOMER_SERVICE_UNAVAILABLE', 'Customer service is unavailable and no cached data exists');
    }
  }

  private async failOrder(
    order: OrderWithPaymentMethod,
    status: 'FAILED' | 'PAYMENT_FAILED',
    code: string,
    message: string,
    inventoryStatus?: 'NONE' | 'UNKNOWN',
  ): Promise<OrderWithPaymentMethod> {
    const failed = await this.db.transaction(async (client) => {
      const updated = await this.orders.transition(
        order.id,
        ['PENDING', 'PENDING_PAYMENT'],
        status,
        { failureCode: code, failureReason: message, ...(inventoryStatus ? { inventoryStatus } : {}) },
        message,
        client,
      );
      if (updated && this.mode === 'hybrid' && status === 'FAILED') {
        await this.outbox.addEvent(client, 'order.failed', { ...this.eventData(updated), reason: code });
      }
      return updated;
    });
    if (failed) {
      this.outbox.flush();
      ordersFailedTotal.inc({ service: SERVICE_NAME, reason: code });
      return failed;
    }
    return (await this.orders.findById(order.id))!;
  }

  private async releaseInventory(order: Order): Promise<void> {
    if (order.inventoryStatus === 'NONE' || order.inventoryStatus === 'RELEASED') return;
    try {
      await this.clients.inventory.post(`/internal/reservations/${order.id}/release`);
      await this.orders.update(order.id, { inventoryStatus: 'RELEASED' });
      logger.info('order.stock_released', 'Reserved stock released', { orderId: order.id });
    } catch (error) {
      if (error instanceof UpstreamError && error.statusCode === 404) {
        await this.orders.update(order.id, { inventoryStatus: 'NONE' });
        return;
      }
      logger.error('order.stock_release.failed', 'Could not release stock, the reconciler will retry', { orderId: order.id, error });
    }
  }

  private async commitInventory(order: Order): Promise<void> {
    try {
      await this.clients.inventory.post(`/internal/reservations/${order.id}/commit`);
      await this.orders.update(order.id, { inventoryStatus: 'COMMITTED' });
    } catch (error) {
      // non-critical bookkeeping: stock is already decremented by the reservation
      logger.warn('order.stock_commit.failed', 'Could not commit the reservation', { orderId: order.id, error });
    }
  }

  /** Sync mode notifications; fallback (Phase 5 - Scenario B): queue it, never fail the order. */
  private async notify(type: NotificationType, order: Order, extra: Record<string, unknown> = {}): Promise<void> {
    const payload = {
      type,
      customerId: order.customerId,
      orderId: order.id,
      data: { totalAmount: order.totalAmount, currency: order.currency, orderStatus: order.status, ...extra },
    };
    try {
      await this.clients.notifications.post('/internal/notifications', payload);
    } catch (error) {
      try {
        await this.db.transaction((client) =>
          this.outbox.addToQueue(client, NOTIFICATION_REQUESTS_QUEUE, 'notification.requested', payload),
        );
        this.outbox.flush();
        fallbackExecutionsTotal.inc({ source: SERVICE_NAME, service: 'notification-service', fallback: 'queue_notification' });
        logger.warn('fallback.notification_queued', 'Notification service unavailable: notification queued for later', {
          orderId: order.id,
          notificationType: type,
          reason: error instanceof UpstreamError ? error.kind : 'unknown',
        });
      } catch (queueError) {
        logger.error('notification.lost', 'Notification could not be sent nor queued', { orderId: order.id, error: queueError });
      }
    }
  }

  private async publish(type: string, data: Record<string, unknown>): Promise<void> {
    await this.db.transaction((client) => this.outbox.addEvent(client, type, data));
    this.outbox.flush();
  }

  private async updateAndReload(id: string, patch: { paymentId: string }): Promise<OrderWithPaymentMethod> {
    await this.orders.update(id, patch);
    return (await this.orders.findById(id))!;
  }

  private recordSale(order: Order): void {
    orderValueTotal.inc({ service: SERVICE_NAME, currency: order.currency }, order.totalAmount);
    for (const item of order.items) {
      orderItemsSoldTotal.inc(
        { service: SERVICE_NAME, product_id: item.productId, product: item.productName ?? item.productId },
        item.quantity,
      );
    }
  }

  private paymentRequest(order: OrderWithPaymentMethod) {
    return {
      orderId: order.id,
      customerId: order.customerId,
      amount: order.totalAmount,
      currency: order.currency,
      paymentMethod: order.paymentMethod,
    };
  }

  private eventData(order: Order): Record<string, unknown> {
    return {
      orderId: order.id,
      customerId: order.customerId,
      totalAmount: order.totalAmount,
      currency: order.currency,
      orderStatus: order.status,
      items: order.items.map((item) => ({ productId: item.productId, productName: item.productName, quantity: item.quantity })),
    };
  }
}

function mergeItems(items: Array<{ productId: string; quantity: number }>) {
  const merged = new Map<string, number>();
  for (const item of items) merged.set(item.productId, (merged.get(item.productId) ?? 0) + item.quantity);
  return [...merged.entries()].map(([productId, quantity]) => ({ productId, quantity }));
}

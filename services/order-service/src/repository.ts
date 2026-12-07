import { Address, Database, OUTBOX_SCHEMA, Queryable } from '@ecom/common';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS orders (
  id               UUID PRIMARY KEY,
  customer_id      UUID NOT NULL,
  status           TEXT NOT NULL,
  total_amount     NUMERIC(12, 2) NOT NULL DEFAULT 0,
  currency         TEXT NOT NULL DEFAULT 'USD',
  shipping_address JSONB NOT NULL,
  payment_method   JSONB NOT NULL,
  payment_id       UUID,
  shipment_id      UUID,
  tracking_number  TEXT,
  failure_code     TEXT,
  failure_reason   TEXT,
  inventory_status TEXT NOT NULL DEFAULT 'NONE'
                   CHECK (inventory_status IN ('NONE', 'UNKNOWN', 'RESERVED', 'COMMITTED', 'RELEASED')),
  refund_status    TEXT NOT NULL DEFAULT 'NONE' CHECK (refund_status IN ('NONE', 'PENDING', 'DONE')),
  created_by       UUID,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS orders_customer_idx ON orders (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS orders_status_idx ON orders (status);

CREATE TABLE IF NOT EXISTS order_items (
  id           BIGSERIAL PRIMARY KEY,
  order_id     UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id   UUID NOT NULL,
  product_name TEXT,
  sku          TEXT,
  unit_price   NUMERIC(12, 2),
  quantity     INTEGER NOT NULL CHECK (quantity > 0),
  UNIQUE (order_id, product_id)
);

CREATE TABLE IF NOT EXISTS order_status_history (
  id          BIGSERIAL PRIMARY KEY,
  order_id    UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status   TEXT NOT NULL,
  reason      TEXT,
  changed_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS order_status_history_order_idx ON order_status_history (order_id, id);

-- last time the reconciler re-requested a shipment for a PAID order (throttles the recovery)
ALTER TABLE orders ADD COLUMN IF NOT EXISTS shipment_requested_at TIMESTAMPTZ;
${OUTBOX_SCHEMA}
`;

export const ORDER_STATUSES = [
  'PENDING',
  'PENDING_PAYMENT',
  'PAID',
  'SHIPPED',
  'DELIVERED',
  'CANCELLED',
  'FAILED',
  'PAYMENT_FAILED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
export type InventoryStatus = 'NONE' | 'UNKNOWN' | 'RESERVED' | 'COMMITTED' | 'RELEASED';
export type RefundStatus = 'NONE' | 'PENDING' | 'DONE';

export interface PaymentMethod {
  type: 'card' | 'paypal';
  token: string;
}

export interface OrderItem {
  productId: string;
  productName: string | null;
  sku: string | null;
  unitPrice: number | null;
  quantity: number;
}

export interface Order {
  id: string;
  customerId: string;
  status: OrderStatus;
  totalAmount: number;
  currency: string;
  shippingAddress: Address;
  paymentId: string | null;
  shipmentId: string | null;
  trackingNumber: string | null;
  failureCode: string | null;
  failureReason: string | null;
  inventoryStatus: InventoryStatus;
  refundStatus: RefundStatus;
  createdBy: string | null;
  createdAt: Date;
  updatedAt: Date;
  items: OrderItem[];
}

/** Payment method is kept internally (needed to queue deferred payments) but never returned by the API. */
export interface OrderWithPaymentMethod extends Order {
  paymentMethod: PaymentMethod;
}

interface OrderRow {
  id: string;
  customer_id: string;
  status: OrderStatus;
  total_amount: number;
  currency: string;
  shipping_address: Address;
  payment_method: PaymentMethod;
  payment_id: string | null;
  shipment_id: string | null;
  tracking_number: string | null;
  failure_code: string | null;
  failure_reason: string | null;
  inventory_status: InventoryStatus;
  refund_status: RefundStatus;
  created_by: string | null;
  created_at: Date;
  updated_at: Date;
}

interface ItemRow {
  order_id: string;
  product_id: string;
  product_name: string | null;
  sku: string | null;
  unit_price: number | null;
  quantity: number;
}

export interface OrderPatch {
  totalAmount?: number;
  paymentId?: string;
  shipmentId?: string;
  trackingNumber?: string | null;
  failureCode?: string | null;
  failureReason?: string | null;
  inventoryStatus?: InventoryStatus;
  refundStatus?: RefundStatus;
}

const PATCH_COLUMNS: Record<keyof OrderPatch, string> = {
  totalAmount: 'total_amount',
  paymentId: 'payment_id',
  shipmentId: 'shipment_id',
  trackingNumber: 'tracking_number',
  failureCode: 'failure_code',
  failureReason: 'failure_reason',
  inventoryStatus: 'inventory_status',
  refundStatus: 'refund_status',
};

const toOrder = (row: OrderRow, items: ItemRow[]): OrderWithPaymentMethod => ({
  id: row.id,
  customerId: row.customer_id,
  status: row.status,
  totalAmount: row.total_amount,
  currency: row.currency,
  shippingAddress: row.shipping_address,
  paymentMethod: row.payment_method,
  paymentId: row.payment_id,
  shipmentId: row.shipment_id,
  trackingNumber: row.tracking_number,
  failureCode: row.failure_code,
  failureReason: row.failure_reason,
  inventoryStatus: row.inventory_status,
  refundStatus: row.refund_status,
  createdBy: row.created_by,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
  items: items.map((item) => ({
    productId: item.product_id,
    productName: item.product_name,
    sku: item.sku,
    unitPrice: item.unit_price,
    quantity: item.quantity,
  })),
});

/** Strips internal fields before returning an order to API clients. */
export function toPublicOrder(order: OrderWithPaymentMethod | Order): Order {
  const { paymentMethod: _paymentMethod, ...rest } = order as OrderWithPaymentMethod;
  return rest;
}

export class OrderRepository {
  constructor(private readonly db: Database) {}

  async insert(
    input: {
      id: string;
      customerId: string;
      shippingAddress: Address;
      paymentMethod: PaymentMethod;
      currency: string;
      createdBy: string;
      items: Array<{ productId: string; quantity: number }>;
    },
  ): Promise<OrderWithPaymentMethod> {
    await this.db.transaction(async (client) => {
      await this.db.query(
        'orders.insert',
        `INSERT INTO orders (id, customer_id, status, currency, shipping_address, payment_method, created_by)
         VALUES ($1, $2, 'PENDING', $3, $4, $5, $6)`,
        [input.id, input.customerId, input.currency, JSON.stringify(input.shippingAddress), JSON.stringify(input.paymentMethod), input.createdBy],
        client,
      );
      for (const item of input.items) {
        await this.db.query(
          'order_items.insert',
          'INSERT INTO order_items (order_id, product_id, quantity) VALUES ($1, $2, $3)',
          [input.id, item.productId, item.quantity],
          client,
        );
      }
      await this.db.query(
        'order_status_history.insert',
        `INSERT INTO order_status_history (order_id, from_status, to_status, reason) VALUES ($1, NULL, 'PENDING', 'Order received')`,
        [input.id],
        client,
      );
    });
    return (await this.findById(input.id))!;
  }

  async findById(id: string, client?: Queryable): Promise<OrderWithPaymentMethod | null> {
    const { rows } = await this.db.query<OrderRow>('orders.find_by_id', 'SELECT * FROM orders WHERE id = $1', [id], client);
    if (!rows[0]) return null;
    const items = await this.db.query<ItemRow>(
      'order_items.find_by_order',
      'SELECT * FROM order_items WHERE order_id = $1 ORDER BY id',
      [id],
      client,
    );
    return toOrder(rows[0], items.rows);
  }

  async list(filter: { customerId?: string; status?: OrderStatus; limit: number; offset: number }) {
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (filter.customerId) {
      params.push(filter.customerId);
      conditions.push(`customer_id = $${params.length}`);
    }
    if (filter.status) {
      params.push(filter.status);
      conditions.push(`status = $${params.length}`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const total = await this.db.query<{ count: number }>('orders.count', `SELECT count(*)::int AS count FROM orders ${where}`, params);
    params.push(filter.limit, filter.offset);
    const { rows } = await this.db.query<OrderRow>(
      'orders.list',
      `SELECT * FROM orders ${where} ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    const ids = rows.map((row) => row.id);
    const items = ids.length
      ? (await this.db.query<ItemRow>('order_items.find_by_orders', 'SELECT * FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY id', [ids])).rows
      : [];
    return {
      data: rows.map((row) => toPublicOrder(toOrder(row, items.filter((item) => item.order_id === row.id)))),
      total: total.rows[0]?.count ?? 0,
    };
  }

  async history(orderId: string) {
    const { rows } = await this.db.query<{ from_status: string | null; to_status: string; reason: string | null; changed_at: Date }>(
      'order_status_history.find',
      'SELECT from_status, to_status, reason, changed_at FROM order_status_history WHERE order_id = $1 ORDER BY id',
      [orderId],
    );
    return rows.map((row) => ({ from: row.from_status, to: row.to_status, reason: row.reason, changedAt: row.changed_at }));
  }

  /** Stores prices and names returned by the inventory reservation. */
  async applyPricing(
    orderId: string,
    items: Array<{ productId: string; name: string; sku: string; unitPrice: number }>,
    totalAmount: number,
  ): Promise<void> {
    await this.db.transaction(async (client) => {
      for (const item of items) {
        await this.db.query(
          'order_items.price',
          'UPDATE order_items SET product_name = $3, sku = $4, unit_price = $5 WHERE order_id = $1 AND product_id = $2',
          [orderId, item.productId, item.name, item.sku, item.unitPrice],
          client,
        );
      }
      await this.db.query(
        'orders.set_total',
        `UPDATE orders SET total_amount = $2, inventory_status = 'RESERVED', updated_at = now() WHERE id = $1`,
        [orderId, totalAmount],
        client,
      );
    });
  }

  /**
   * Guarded state transition: only applied when the current status is one of
   * `from` (optimistic concurrency between the synchronous flow and event consumers).
   * Returns the updated order, or null when the order was not in an expected state.
   */
  async transition(
    id: string,
    from: OrderStatus[],
    to: OrderStatus,
    patch: OrderPatch | ((current: OrderStatus) => OrderPatch) = {},
    reason: string | null = null,
    client?: Queryable,
  ): Promise<OrderWithPaymentMethod | null> {
    const run = async (tx: Queryable) => {
      const previous = await this.db.query<{ status: OrderStatus }>(
        'orders.lock_status',
        'SELECT status FROM orders WHERE id = $1 FOR UPDATE',
        [id],
        tx,
      );
      const current = previous.rows[0]?.status;
      if (!current || !from.includes(current)) return null;
      // the patch may depend on the status read under the row lock
      const { sets, params } = this.patchToSql(typeof patch === 'function' ? patch(current) : patch, 3);
      await this.db.query(
        'orders.transition',
        `UPDATE orders SET status = $2${sets ? `, ${sets}` : ''}, updated_at = now() WHERE id = $1`,
        [id, to, ...params],
        tx,
      );
      await this.db.query(
        'order_status_history.insert',
        'INSERT INTO order_status_history (order_id, from_status, to_status, reason) VALUES ($1, $2, $3, $4)',
        [id, current, to, reason],
        tx,
      );
      return this.findById(id, tx);
    };
    return client ? run(client) : this.db.transaction(run);
  }

  async update(id: string, patch: OrderPatch, client?: Queryable): Promise<void> {
    const { sets, params } = this.patchToSql(patch, 2);
    if (!sets) return;
    await this.db.query('orders.update', `UPDATE orders SET ${sets}, updated_at = now() WHERE id = $1`, [id, ...params], client);
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.db.query('orders.delete', 'DELETE FROM orders WHERE id = $1', [id]);
    return (result.rowCount ?? 0) > 0;
  }

  /** Failed/cancelled orders whose stock may still be held by the Inventory Service. */
  async findNeedingInventoryRelease(limit = 20): Promise<OrderWithPaymentMethod[]> {
    const { rows } = await this.db.query<{ id: string }>(
      'orders.find_needing_release',
      `SELECT id FROM orders
       WHERE status IN ('FAILED', 'PAYMENT_FAILED', 'CANCELLED')
         AND inventory_status IN ('RESERVED', 'UNKNOWN', 'COMMITTED')
       ORDER BY updated_at LIMIT $1`,
      [limit],
    );
    return this.loadAll(rows.map((row) => row.id));
  }

  /** Cancelled orders whose payment still has to be refunded. */
  async findNeedingRefund(limit = 20): Promise<OrderWithPaymentMethod[]> {
    const { rows } = await this.db.query<{ id: string }>(
      'orders.find_needing_refund',
      `SELECT id FROM orders WHERE status = 'CANCELLED' AND refund_status = 'PENDING' ORDER BY updated_at LIMIT $1`,
      [limit],
    );
    return this.loadAll(rows.map((row) => row.id));
  }

  /** Orders stuck in PENDING (e.g. the service crashed in the middle of the flow). */
  async findStalePending(olderThanSeconds: number, limit = 20): Promise<OrderWithPaymentMethod[]> {
    const { rows } = await this.db.query<{ id: string }>(
      'orders.find_stale_pending',
      `SELECT id FROM orders WHERE status = 'PENDING' AND updated_at < now() - make_interval(secs => $1)
       ORDER BY updated_at LIMIT $2`,
      [olderThanSeconds, limit],
    );
    return this.loadAll(rows.map((row) => row.id));
  }

  /**
   * PAID orders that still have no shipment after `olderThanSeconds` (e.g. the
   * shipment request was dead-lettered while the Order Service was down), and
   * whose shipment was not re-requested within that same delay.
   */
  async findUnshipped(olderThanSeconds: number, limit = 20): Promise<OrderWithPaymentMethod[]> {
    const { rows } = await this.db.query<{ id: string }>(
      'orders.find_unshipped',
      `SELECT id FROM orders
       WHERE status = 'PAID' AND shipment_id IS NULL
         AND updated_at < now() - make_interval(secs => $1)
         AND (shipment_requested_at IS NULL OR shipment_requested_at < now() - make_interval(secs => $1))
       ORDER BY updated_at LIMIT $2`,
      [olderThanSeconds, limit],
    );
    return this.loadAll(rows.map((row) => row.id));
  }

  /** Records a shipment re-request; false when the order no longer needs one (guards concurrent replicas). */
  async markShipmentRequested(id: string, olderThanSeconds: number, client: Queryable): Promise<boolean> {
    const result = await this.db.query(
      'orders.mark_shipment_requested',
      `UPDATE orders SET shipment_requested_at = now()
       WHERE id = $1 AND status = 'PAID' AND shipment_id IS NULL
         AND (shipment_requested_at IS NULL OR shipment_requested_at < now() - make_interval(secs => $2))`,
      [id, olderThanSeconds],
      client,
    );
    return (result.rowCount ?? 0) > 0;
  }

  async countByStatus(): Promise<Array<{ status: OrderStatus; count: number }>> {
    const { rows } = await this.db.query<{ status: OrderStatus; count: number }>(
      'orders.count_by_status',
      'SELECT status, count(*)::int AS count FROM orders GROUP BY status',
    );
    return rows;
  }

  private async loadAll(ids: string[]): Promise<OrderWithPaymentMethod[]> {
    const orders: OrderWithPaymentMethod[] = [];
    for (const id of ids) {
      const order = await this.findById(id);
      if (order) orders.push(order);
    }
    return orders;
  }

  private patchToSql(patch: OrderPatch, firstIndex: number): { sets: string; params: unknown[] } {
    const sets: string[] = [];
    const params: unknown[] = [];
    for (const [key, column] of Object.entries(PATCH_COLUMNS) as Array<[keyof OrderPatch, string]>) {
      if (patch[key] === undefined) continue;
      params.push(patch[key]);
      sets.push(`${column} = $${firstIndex + params.length - 1}`);
    }
    return { sets: sets.join(', '), params };
  }
}

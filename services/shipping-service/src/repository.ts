import crypto from 'node:crypto';
import { Address, Database, OUTBOX_SCHEMA, Queryable } from '@ecom/common';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS shipments (
  id                 UUID PRIMARY KEY,
  order_id           UUID NOT NULL UNIQUE,
  customer_id        UUID NOT NULL,
  status             TEXT NOT NULL CHECK (status IN ('CREATED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')),
  carrier            TEXT NOT NULL,
  tracking_number    TEXT NOT NULL UNIQUE,
  address            JSONB NOT NULL,
  items              JSONB NOT NULL,
  estimated_delivery DATE NOT NULL,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS shipments_customer_idx ON shipments (customer_id);

-- orders cancelled before/while their shipment was being created (tombstones)
CREATE TABLE IF NOT EXISTS cancelled_orders (
  order_id     UUID PRIMARY KEY,
  cancelled_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
${OUTBOX_SCHEMA}
`;

export const SHIPMENT_STATUSES = ['CREATED', 'IN_TRANSIT', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'] as const;
export type ShipmentStatus = (typeof SHIPMENT_STATUSES)[number];

export interface ShipmentItem {
  productId: string;
  name: string | null;
  quantity: number;
}

interface ShipmentRow {
  id: string;
  order_id: string;
  customer_id: string;
  status: ShipmentStatus;
  carrier: string;
  tracking_number: string;
  address: Address;
  items: ShipmentItem[];
  estimated_delivery: Date;
  created_at: Date;
  updated_at: Date;
}

export interface Shipment {
  id: string;
  orderId: string;
  customerId: string;
  status: ShipmentStatus;
  carrier: string;
  trackingNumber: string;
  address: Address;
  items: ShipmentItem[];
  estimatedDelivery: string;
  createdAt: Date;
  updatedAt: Date;
}

const toShipment = (row: ShipmentRow): Shipment => ({
  id: row.id,
  orderId: row.order_id,
  customerId: row.customer_id,
  status: row.status,
  carrier: row.carrier,
  trackingNumber: row.tracking_number,
  address: row.address,
  items: row.items,
  estimatedDelivery: row.estimated_delivery.toISOString().slice(0, 10),
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const CARRIERS = ['DHL', 'UPS', 'FedEx', 'La Poste'];

export class ShipmentRepository {
  constructor(private readonly db: Database) {}

  async findById(id: string): Promise<Shipment | null> {
    const { rows } = await this.db.query<ShipmentRow>('shipments.find_by_id', 'SELECT * FROM shipments WHERE id = $1', [id]);
    return rows[0] ? toShipment(rows[0]) : null;
  }

  async findByOrderId(orderId: string): Promise<Shipment | null> {
    const { rows } = await this.db.query<ShipmentRow>(
      'shipments.find_by_order',
      'SELECT * FROM shipments WHERE order_id = $1',
      [orderId],
    );
    return rows[0] ? toShipment(rows[0]) : null;
  }

  async list(filter: { customerId?: string; status?: ShipmentStatus; limit: number; offset: number }) {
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
    const total = await this.db.query<{ count: number }>('shipments.count', `SELECT count(*)::int AS count FROM shipments ${where}`, params);
    params.push(filter.limit, filter.offset);
    const { rows } = await this.db.query<ShipmentRow>(
      'shipments.list',
      `SELECT * FROM shipments ${where} ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return { data: rows.map(toShipment), total: total.rows[0]?.count ?? 0 };
  }

  /** Serializes shipment creation and cancellation for one order (call inside a transaction). */
  async lockOrder(client: Queryable, orderId: string): Promise<void> {
    await this.db.query('shipments.lock_order', 'SELECT pg_advisory_xact_lock(hashtext($1))', [orderId], client);
  }

  async isCancelled(client: Queryable, orderId: string): Promise<boolean> {
    const { rowCount } = await this.db.query('cancelled_orders.find', 'SELECT 1 FROM cancelled_orders WHERE order_id = $1', [orderId], client);
    return (rowCount ?? 0) > 0;
  }

  /** Records the cancellation and cancels a shipment that has not left the warehouse yet. */
  async cancelForOrder(client: Queryable, orderId: string): Promise<Shipment | null> {
    await this.db.query(
      'cancelled_orders.insert',
      'INSERT INTO cancelled_orders (order_id) VALUES ($1) ON CONFLICT (order_id) DO NOTHING',
      [orderId],
      client,
    );
    const { rows } = await this.db.query<ShipmentRow>(
      'shipments.cancel',
      `UPDATE shipments SET status = 'CANCELLED', updated_at = now()
       WHERE order_id = $1 AND status = 'CREATED' RETURNING *`,
      [orderId],
      client,
    );
    return rows[0] ? toShipment(rows[0]) : null;
  }

  /** Creates the shipment unless one exists for the order (idempotent). */
  async insertIfAbsent(
    client: Queryable,
    input: { orderId: string; customerId: string; address: Address; items: ShipmentItem[] },
  ): Promise<Shipment | null> {
    const carrier = CARRIERS[crypto.randomInt(CARRIERS.length)]!;
    const trackingNumber = `${carrier.replace(/\s/g, '').slice(0, 3).toUpperCase()}${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
    const { rows } = await this.db.query<ShipmentRow>(
      'shipments.insert',
      `INSERT INTO shipments (id, order_id, customer_id, status, carrier, tracking_number, address, items, estimated_delivery)
       VALUES ($1, $2, $3, 'CREATED', $4, $5, $6, $7, (now() + make_interval(days => $8))::date)
       ON CONFLICT (order_id) DO NOTHING RETURNING *`,
      [
        crypto.randomUUID(),
        input.orderId,
        input.customerId,
        carrier,
        trackingNumber,
        JSON.stringify(input.address),
        JSON.stringify(input.items),
        3 + crypto.randomInt(3),
      ],
      client,
    );
    return rows[0] ? toShipment(rows[0]) : null;
  }

  async updateStatus(client: Queryable, id: string, from: ShipmentStatus[], to: ShipmentStatus): Promise<Shipment | null> {
    const { rows } = await this.db.query<ShipmentRow>(
      'shipments.update_status',
      `UPDATE shipments SET status = $2, updated_at = now() WHERE id = $1 AND status = ANY($3::text[]) RETURNING *`,
      [id, to, from],
      client,
    );
    return rows[0] ? toShipment(rows[0]) : null;
  }
}

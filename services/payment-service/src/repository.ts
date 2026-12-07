import crypto from 'node:crypto';
import { Database, OUTBOX_SCHEMA, Queryable } from '@ecom/common';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS payments (
  id              UUID PRIMARY KEY,
  order_id        UUID NOT NULL UNIQUE,
  customer_id     UUID NOT NULL,
  amount          NUMERIC(12, 2) NOT NULL CHECK (amount >= 0),
  currency        TEXT NOT NULL,
  status          TEXT NOT NULL CHECK (status IN ('COMPLETED', 'FAILED', 'REFUNDED')),
  method          TEXT NOT NULL,
  transaction_ref TEXT,
  failure_reason  TEXT,
  source          TEXT NOT NULL CHECK (source IN ('api', 'queue')),
  refunded_at     TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payments_customer_idx ON payments (customer_id);
${OUTBOX_SCHEMA}
`;

export type PaymentStatus = 'COMPLETED' | 'FAILED' | 'REFUNDED';

interface PaymentRow {
  id: string;
  order_id: string;
  customer_id: string;
  amount: number;
  currency: string;
  status: PaymentStatus;
  method: string;
  transaction_ref: string | null;
  failure_reason: string | null;
  source: 'api' | 'queue';
  refunded_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface Payment {
  id: string;
  orderId: string;
  customerId: string;
  amount: number;
  currency: string;
  status: PaymentStatus;
  method: string;
  transactionRef: string | null;
  failureReason: string | null;
  source: 'api' | 'queue';
  refundedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const toPayment = (row: PaymentRow): Payment => ({
  id: row.id,
  orderId: row.order_id,
  customerId: row.customer_id,
  amount: row.amount,
  currency: row.currency,
  status: row.status,
  method: row.method,
  transactionRef: row.transaction_ref,
  failureReason: row.failure_reason,
  source: row.source,
  refundedAt: row.refunded_at,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export class PaymentRepository {
  constructor(private readonly db: Database) {}

  async findById(id: string): Promise<Payment | null> {
    const { rows } = await this.db.query<PaymentRow>('payments.find_by_id', 'SELECT * FROM payments WHERE id = $1', [id]);
    return rows[0] ? toPayment(rows[0]) : null;
  }

  async findByOrderId(orderId: string, client?: Queryable): Promise<Payment | null> {
    const { rows } = await this.db.query<PaymentRow>(
      'payments.find_by_order',
      'SELECT * FROM payments WHERE order_id = $1',
      [orderId],
      client,
    );
    return rows[0] ? toPayment(rows[0]) : null;
  }

  async list(filter: { customerId?: string; status?: PaymentStatus; limit: number; offset: number }) {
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
    const total = await this.db.query<{ count: number }>('payments.count', `SELECT count(*)::int AS count FROM payments ${where}`, params);
    params.push(filter.limit, filter.offset);
    const { rows } = await this.db.query<PaymentRow>(
      'payments.list',
      `SELECT * FROM payments ${where} ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return { data: rows.map(toPayment), total: total.rows[0]?.count ?? 0 };
  }

  /** Inserts the payment unless one already exists for the order (idempotency). */
  async insertIfAbsent(
    client: Queryable,
    input: {
      orderId: string;
      customerId: string;
      amount: number;
      currency: string;
      status: 'COMPLETED' | 'FAILED';
      method: string;
      failureReason: string | null;
      source: 'api' | 'queue';
    },
  ): Promise<Payment | null> {
    const { rows } = await this.db.query<PaymentRow>(
      'payments.insert',
      `INSERT INTO payments (id, order_id, customer_id, amount, currency, status, method, transaction_ref, failure_reason, source)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
       ON CONFLICT (order_id) DO NOTHING RETURNING *`,
      [
        crypto.randomUUID(),
        input.orderId,
        input.customerId,
        input.amount,
        input.currency,
        input.status,
        input.method,
        input.status === 'COMPLETED' ? `txn_${crypto.randomBytes(8).toString('hex')}` : null,
        input.failureReason,
        input.source,
      ],
      client,
    );
    return rows[0] ? toPayment(rows[0]) : null;
  }

  async markRefunded(client: Queryable, orderId: string): Promise<Payment | null> {
    const { rows } = await this.db.query<PaymentRow>(
      'payments.refund',
      `UPDATE payments SET status = 'REFUNDED', refunded_at = now(), updated_at = now()
       WHERE order_id = $1 AND status = 'COMPLETED' RETURNING *`,
      [orderId],
      client,
    );
    return rows[0] ? toPayment(rows[0]) : null;
  }
}

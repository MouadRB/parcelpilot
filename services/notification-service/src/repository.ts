import crypto from 'node:crypto';
import { Database } from '@ecom/common';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS notifications (
  id             UUID PRIMARY KEY,
  customer_id    UUID,
  order_id       UUID,
  type           TEXT NOT NULL,
  channel        TEXT NOT NULL CHECK (channel IN ('EMAIL', 'SMS', 'ONCALL')),
  recipient      TEXT NOT NULL,
  subject        TEXT NOT NULL,
  body           TEXT NOT NULL,
  status         TEXT NOT NULL CHECK (status IN ('SENT', 'FAILED')),
  dedupe_key     TEXT UNIQUE,
  correlation_id TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notifications_customer_idx ON notifications (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS notifications_order_idx ON notifications (order_id);
`;

export type Channel = 'EMAIL' | 'SMS' | 'ONCALL';

interface NotificationRow {
  id: string;
  customer_id: string | null;
  order_id: string | null;
  type: string;
  channel: Channel;
  recipient: string;
  subject: string;
  body: string;
  status: 'SENT' | 'FAILED';
  correlation_id: string | null;
  created_at: Date;
}

export interface Notification {
  id: string;
  customerId: string | null;
  orderId: string | null;
  type: string;
  channel: Channel;
  recipient: string;
  subject: string;
  body: string;
  status: 'SENT' | 'FAILED';
  correlationId: string | null;
  createdAt: Date;
}

const toNotification = (row: NotificationRow): Notification => ({
  id: row.id,
  customerId: row.customer_id,
  orderId: row.order_id,
  type: row.type,
  channel: row.channel,
  recipient: row.recipient,
  subject: row.subject,
  body: row.body,
  status: row.status,
  correlationId: row.correlation_id,
  createdAt: row.created_at,
});

export class NotificationRepository {
  constructor(private readonly db: Database) {}

  /** Returns null when a notification with the same dedupe key already exists (duplicate event). */
  async insertIfAbsent(input: Omit<Notification, 'id' | 'createdAt'> & { dedupeKey: string | null }): Promise<Notification | null> {
    const { rows } = await this.db.query<NotificationRow>(
      'notifications.insert',
      `INSERT INTO notifications (id, customer_id, order_id, type, channel, recipient, subject, body, status, dedupe_key, correlation_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (dedupe_key) DO NOTHING RETURNING *`,
      [
        crypto.randomUUID(),
        input.customerId,
        input.orderId,
        input.type,
        input.channel,
        input.recipient,
        input.subject,
        input.body,
        input.status,
        input.dedupeKey,
        input.correlationId,
      ],
    );
    return rows[0] ? toNotification(rows[0]) : null;
  }

  async findById(id: string): Promise<Notification | null> {
    const { rows } = await this.db.query<NotificationRow>('notifications.find_by_id', 'SELECT * FROM notifications WHERE id = $1', [id]);
    return rows[0] ? toNotification(rows[0]) : null;
  }

  async list(filter: { customerId?: string; orderId?: string; type?: string; limit: number; offset: number }) {
    const conditions: string[] = [];
    const params: unknown[] = [];
    for (const [column, value] of [
      ['customer_id', filter.customerId],
      ['order_id', filter.orderId],
      ['type', filter.type],
    ] as const) {
      if (value === undefined) continue;
      params.push(value);
      conditions.push(`${column} = $${params.length}`);
    }
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const total = await this.db.query<{ count: number }>('notifications.count', `SELECT count(*)::int AS count FROM notifications ${where}`, params);
    params.push(filter.limit, filter.offset);
    const { rows } = await this.db.query<NotificationRow>(
      'notifications.list',
      `SELECT * FROM notifications ${where} ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return { data: rows.map(toNotification), total: total.rows[0]?.count ?? 0 };
  }
}

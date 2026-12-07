import crypto from 'node:crypto';
import { Address, Database } from '@ecom/common';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS customers (
  id              UUID PRIMARY KEY,
  first_name      TEXT NOT NULL,
  last_name       TEXT NOT NULL,
  email           TEXT NOT NULL,
  phone           TEXT,
  address         JSONB,
  idempotency_key TEXT UNIQUE,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS customers_email_unique ON customers (lower(email));
`;

interface CustomerRow {
  id: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string | null;
  address: Address | null;
  created_at: Date;
  updated_at: Date;
}

export interface Customer {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  address: Address | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CustomerInput {
  firstName: string;
  lastName: string;
  email: string;
  phone?: string | null;
  address?: Address | null;
}

const toCustomer = (row: CustomerRow): Customer => ({
  id: row.id,
  firstName: row.first_name,
  lastName: row.last_name,
  email: row.email,
  phone: row.phone,
  address: row.address,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export class CustomerRepository {
  constructor(private readonly db: Database) {}

  async findById(id: string): Promise<Customer | null> {
    const { rows } = await this.db.query<CustomerRow>('customers.find_by_id', 'SELECT * FROM customers WHERE id = $1', [id]);
    return rows[0] ? toCustomer(rows[0]) : null;
  }

  async findByEmail(email: string): Promise<Customer | null> {
    const { rows } = await this.db.query<CustomerRow>(
      'customers.find_by_email',
      'SELECT * FROM customers WHERE lower(email) = lower($1)',
      [email],
    );
    return rows[0] ? toCustomer(rows[0]) : null;
  }

  async findByIdempotencyKey(key: string): Promise<Customer | null> {
    const { rows } = await this.db.query<CustomerRow>(
      'customers.find_by_idempotency_key',
      'SELECT * FROM customers WHERE idempotency_key = $1',
      [key],
    );
    return rows[0] ? toCustomer(rows[0]) : null;
  }

  async list(filter: { search?: string; limit: number; offset: number }): Promise<{ data: Customer[]; total: number }> {
    const params: unknown[] = [];
    let where = '';
    if (filter.search) {
      params.push(`%${filter.search}%`);
      where = `WHERE first_name ILIKE $1 OR last_name ILIKE $1 OR email ILIKE $1`;
    }
    const total = await this.db.query<{ count: number }>('customers.count', `SELECT count(*)::int AS count FROM customers ${where}`, params);
    params.push(filter.limit, filter.offset);
    const { rows } = await this.db.query<CustomerRow>(
      'customers.list',
      `SELECT * FROM customers ${where} ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return { data: rows.map(toCustomer), total: total.rows[0]?.count ?? 0 };
  }

  async create(input: CustomerInput, idempotencyKey?: string): Promise<Customer> {
    const { rows } = await this.db.query<CustomerRow>(
      'customers.insert',
      `INSERT INTO customers (id, first_name, last_name, email, phone, address, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [
        crypto.randomUUID(),
        input.firstName,
        input.lastName,
        input.email.toLowerCase(),
        input.phone ?? null,
        input.address ? JSON.stringify(input.address) : null,
        idempotencyKey ?? null,
      ],
    );
    return toCustomer(rows[0]!);
  }

  async update(id: string, input: Partial<CustomerInput>): Promise<Customer | null> {
    const { rows } = await this.db.query<CustomerRow>(
      'customers.update',
      `UPDATE customers SET
         first_name = COALESCE($2, first_name),
         last_name  = COALESCE($3, last_name),
         email      = COALESCE($4, email),
         phone      = CASE WHEN $5::boolean THEN $6 ELSE phone END,
         address    = CASE WHEN $7::boolean THEN $8::jsonb ELSE address END,
         updated_at = now()
       WHERE id = $1 RETURNING *`,
      [
        id,
        input.firstName ?? null,
        input.lastName ?? null,
        input.email?.toLowerCase() ?? null,
        input.phone !== undefined,
        input.phone ?? null,
        input.address !== undefined,
        input.address ? JSON.stringify(input.address) : null,
      ],
    );
    return rows[0] ? toCustomer(rows[0]) : null;
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.db.query('customers.delete', 'DELETE FROM customers WHERE id = $1', [id]);
    return (result.rowCount ?? 0) > 0;
  }
}

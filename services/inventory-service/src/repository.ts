import crypto from 'node:crypto';
import { AppError, Database, conflict, logger, notFound } from '@ecom/common';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS products (
  id                  UUID PRIMARY KEY,
  sku                 TEXT NOT NULL UNIQUE,
  name                TEXT NOT NULL,
  description         TEXT,
  price               NUMERIC(12, 2) NOT NULL CHECK (price >= 0),
  stock               INTEGER NOT NULL CHECK (stock >= 0),
  low_stock_threshold INTEGER NOT NULL DEFAULT 5 CHECK (low_stock_threshold >= 0),
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS reservations (
  order_id     UUID PRIMARY KEY,
  status       TEXT NOT NULL CHECK (status IN ('RESERVED', 'COMMITTED', 'RELEASED')),
  items        JSONB NOT NULL,
  total_amount NUMERIC(12, 2) NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
`;

interface ProductRow {
  id: string;
  sku: string;
  name: string;
  description: string | null;
  price: number;
  stock: number;
  low_stock_threshold: number;
  created_at: Date;
  updated_at: Date;
}

export interface Product {
  id: string;
  sku: string;
  name: string;
  description: string | null;
  price: number;
  stock: number;
  lowStockThreshold: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProductInput {
  sku: string;
  name: string;
  description?: string | null;
  price: number;
  stock: number;
  lowStockThreshold?: number;
}

export interface ReservedItem {
  productId: string;
  sku: string;
  name: string;
  unitPrice: number;
  quantity: number;
}

export type ReservationStatus = 'RESERVED' | 'COMMITTED' | 'RELEASED';

export interface Reservation {
  orderId: string;
  status: ReservationStatus;
  items: ReservedItem[];
  totalAmount: number;
  createdAt: Date;
  updatedAt: Date;
}

interface ReservationRow {
  order_id: string;
  status: ReservationStatus;
  items: ReservedItem[];
  total_amount: number;
  created_at: Date;
  updated_at: Date;
}

const toProduct = (row: ProductRow): Product => ({
  id: row.id,
  sku: row.sku,
  name: row.name,
  description: row.description,
  price: row.price,
  stock: row.stock,
  lowStockThreshold: row.low_stock_threshold,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const toReservation = (row: ReservationRow): Reservation => ({
  orderId: row.order_id,
  status: row.status,
  items: row.items,
  totalAmount: row.total_amount,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const round2 = (value: number) => Math.round(value * 100) / 100;

export class InventoryRepository {
  constructor(
    private readonly db: Database,
    private readonly onStockChanged: (products: Product[]) => void = () => undefined,
  ) {}

  // ------------------------------------------------------------------ products
  async findById(id: string): Promise<Product | null> {
    const { rows } = await this.db.query<ProductRow>('products.find_by_id', 'SELECT * FROM products WHERE id = $1', [id]);
    return rows[0] ? toProduct(rows[0]) : null;
  }

  async list(filter: { search?: string; lowStockOnly?: boolean; limit: number; offset: number }) {
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (filter.search) {
      params.push(`%${filter.search}%`);
      conditions.push(`(name ILIKE $${params.length} OR sku ILIKE $${params.length})`);
    }
    if (filter.lowStockOnly) conditions.push('stock <= low_stock_threshold');
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const total = await this.db.query<{ count: number }>('products.count', `SELECT count(*)::int AS count FROM products ${where}`, params);
    params.push(filter.limit, filter.offset);
    const { rows } = await this.db.query<ProductRow>(
      'products.list',
      `SELECT * FROM products ${where} ORDER BY name LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return { data: rows.map(toProduct), total: total.rows[0]?.count ?? 0 };
  }

  async all(): Promise<Product[]> {
    const { rows } = await this.db.query<ProductRow>('products.all', 'SELECT * FROM products');
    return rows.map(toProduct);
  }

  async create(input: ProductInput): Promise<Product> {
    const { rows } = await this.db.query<ProductRow>(
      'products.insert',
      `INSERT INTO products (id, sku, name, description, price, stock, low_stock_threshold)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [crypto.randomUUID(), input.sku, input.name, input.description ?? null, input.price, input.stock, input.lowStockThreshold ?? 5],
    );
    const product = toProduct(rows[0]!);
    this.onStockChanged([product]);
    return product;
  }

  async update(id: string, input: Partial<Omit<ProductInput, 'stock'>>): Promise<Product | null> {
    const { rows } = await this.db.query<ProductRow>(
      'products.update',
      `UPDATE products SET
         sku = COALESCE($2, sku),
         name = COALESCE($3, name),
         description = CASE WHEN $4::boolean THEN $5 ELSE description END,
         price = COALESCE($6, price),
         low_stock_threshold = COALESCE($7, low_stock_threshold),
         updated_at = now()
       WHERE id = $1 RETURNING *`,
      [
        id,
        input.sku ?? null,
        input.name ?? null,
        input.description !== undefined,
        input.description ?? null,
        input.price ?? null,
        input.lowStockThreshold ?? null,
      ],
    );
    return rows[0] ? toProduct(rows[0]) : null;
  }

  /** Sets the stock (`set`) or applies a relative adjustment (`delta`). */
  async adjustStock(id: string, change: { set?: number; delta?: number }): Promise<Product> {
    const { rows } = await this.db.query<ProductRow>(
      'products.adjust_stock',
      `UPDATE products SET stock = CASE WHEN $2::int IS NOT NULL THEN $2::int ELSE stock + $3::int END, updated_at = now()
       WHERE id = $1 AND (CASE WHEN $2::int IS NOT NULL THEN $2::int ELSE stock + $3::int END) >= 0
       RETURNING *`,
      [id, change.set ?? null, change.delta ?? 0],
    );
    if (!rows[0]) {
      if (!(await this.findById(id))) throw notFound('Product', id);
      throw conflict('NEGATIVE_STOCK', 'Stock cannot become negative');
    }
    const product = toProduct(rows[0]);
    this.onStockChanged([product]);
    return product;
  }

  async delete(id: string): Promise<boolean> {
    const result = await this.db.query('products.delete', 'DELETE FROM products WHERE id = $1', [id]);
    return (result.rowCount ?? 0) > 0;
  }

  async seed(products: ProductInput[]): Promise<void> {
    const { rows } = await this.db.query<{ count: number }>('products.count_all', 'SELECT count(*)::int AS count FROM products');
    if ((rows[0]?.count ?? 0) > 0) return;
    for (const product of products) {
      await this.db.query(
        'products.seed',
        `INSERT INTO products (id, sku, name, description, price, stock, low_stock_threshold)
         VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (sku) DO NOTHING`,
        [crypto.randomUUID(), product.sku, product.name, product.description ?? null, product.price, product.stock, product.lowStockThreshold ?? 5],
      );
    }
    logger.info('inventory.seeded', `Seeded ${products.length} products`, { count: products.length });
  }

  // -------------------------------------------------------------- reservations
  async findReservation(orderId: string): Promise<Reservation | null> {
    const { rows } = await this.db.query<ReservationRow>(
      'reservations.find',
      'SELECT * FROM reservations WHERE order_id = $1',
      [orderId],
    );
    return rows[0] ? toReservation(rows[0]) : null;
  }

  /**
   * Atomically reserves stock for an order. Idempotent per orderId: a retried
   * call returns the existing reservation instead of reserving twice.
   * Rows are locked in a stable order to avoid deadlocks between concurrent orders.
   */
  async reserve(orderId: string, requested: Array<{ productId: string; quantity: number }>): Promise<{ reservation: Reservation; created: boolean }> {
    const quantities = new Map<string, number>();
    for (const item of requested) quantities.set(item.productId, (quantities.get(item.productId) ?? 0) + item.quantity);
    const productIds = [...quantities.keys()].sort();

    const outcome = await this.db.transaction(async (client) => {
      // serialize concurrent retries for the same order
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [orderId]);
      const existing = await this.db.query<ReservationRow>(
        'reservations.find',
        'SELECT * FROM reservations WHERE order_id = $1',
        [orderId],
        client,
      );
      if (existing.rows[0]) return { reservation: toReservation(existing.rows[0]), created: false, updated: [] as Product[] };

      const { rows } = await this.db.query<ProductRow>(
        'products.lock_for_reservation',
        'SELECT * FROM products WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE',
        [productIds],
        client,
      );
      const found = new Map(rows.map((row) => [row.id, row]));
      const missing = productIds.filter((id) => !found.has(id));
      if (missing.length) {
        throw new AppError(404, 'PRODUCT_NOT_FOUND', 'Some products do not exist', { productIds: missing });
      }
      const insufficient = productIds
        .map((id) => ({ row: found.get(id)!, quantity: quantities.get(id)! }))
        .filter(({ row, quantity }) => row.stock < quantity)
        .map(({ row, quantity }) => ({ productId: row.id, sku: row.sku, name: row.name, requested: quantity, available: row.stock }));
      if (insufficient.length) {
        throw new AppError(409, 'INSUFFICIENT_STOCK', 'Not enough stock for some products', { items: insufficient });
      }

      const items: ReservedItem[] = [];
      const updated: Product[] = [];
      for (const id of productIds) {
        const row = found.get(id)!;
        const quantity = quantities.get(id)!;
        const result = await this.db.query<ProductRow>(
          'products.decrement_stock',
          'UPDATE products SET stock = stock - $2, updated_at = now() WHERE id = $1 RETURNING *',
          [id, quantity],
          client,
        );
        updated.push(toProduct(result.rows[0]!));
        items.push({ productId: id, sku: row.sku, name: row.name, unitPrice: row.price, quantity });
      }
      const totalAmount = round2(items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0));
      const inserted = await this.db.query<ReservationRow>(
        'reservations.insert',
        `INSERT INTO reservations (order_id, status, items, total_amount) VALUES ($1, 'RESERVED', $2, $3) RETURNING *`,
        [orderId, JSON.stringify(items), totalAmount],
        client,
      );
      return { reservation: toReservation(inserted.rows[0]!), created: true, updated };
    });

    if (outcome.updated.length) this.onStockChanged(outcome.updated);
    return { reservation: outcome.reservation, created: outcome.created };
  }

  /** Returns reserved (or committed, e.g. cancelled paid order) stock. Idempotent. */
  async release(orderId: string): Promise<{ reservation: Reservation; changed: boolean }> {
    const outcome = await this.db.transaction(async (client) => {
      const { rows } = await this.db.query<ReservationRow>(
        'reservations.lock',
        'SELECT * FROM reservations WHERE order_id = $1 FOR UPDATE',
        [orderId],
        client,
      );
      const row = rows[0];
      if (!row) throw notFound('Reservation for order', orderId);
      if (row.status === 'RELEASED') return { reservation: toReservation(row), changed: false, updated: [] as Product[] };

      const updated: Product[] = [];
      for (const item of [...row.items].sort((a, b) => a.productId.localeCompare(b.productId))) {
        const result = await this.db.query<ProductRow>(
          'products.increment_stock',
          'UPDATE products SET stock = stock + $2, updated_at = now() WHERE id = $1 RETURNING *',
          [item.productId, item.quantity],
          client,
        );
        if (result.rows[0]) updated.push(toProduct(result.rows[0]));
      }
      const released = await this.db.query<ReservationRow>(
        'reservations.release',
        `UPDATE reservations SET status = 'RELEASED', updated_at = now() WHERE order_id = $1 RETURNING *`,
        [orderId],
        client,
      );
      return { reservation: toReservation(released.rows[0]!), changed: true, updated };
    });
    if (outcome.updated.length) this.onStockChanged(outcome.updated);
    return { reservation: outcome.reservation, changed: outcome.changed };
  }

  /** Marks the reservation as definitive (order paid). Idempotent. */
  async commit(orderId: string): Promise<Reservation> {
    const { rows } = await this.db.query<ReservationRow>(
      'reservations.commit',
      `UPDATE reservations SET status = 'COMMITTED', updated_at = now()
       WHERE order_id = $1 AND status IN ('RESERVED', 'COMMITTED') RETURNING *`,
      [orderId],
    );
    if (rows[0]) return toReservation(rows[0]);
    const existing = await this.findReservation(orderId);
    if (!existing) throw notFound('Reservation for order', orderId);
    throw conflict('RESERVATION_RELEASED', 'Reservation was already released');
  }
}

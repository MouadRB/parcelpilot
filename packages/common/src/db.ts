import { Pool, PoolClient, QueryResult, QueryResultRow, types } from 'pg';
import { SERVICE_NAME } from './config';
import { logger } from './logger';
import { createGauge, createHistogram } from './metrics';

// NUMERIC and BIGINT as JS numbers (amounts have 2 decimals, counts are small)
types.setTypeParser(1700, (value) => parseFloat(value));
types.setTypeParser(20, (value) => parseInt(value, 10));

const pools = new Set<Pool>();

createGauge({
  name: 'database_connections_active',
  help: 'Database connections currently checked out of the pool',
  labelNames: ['service'] as const,
  collect() {
    let active = 0;
    for (const pool of pools) active += pool.totalCount - pool.idleCount;
    this.set({ service: SERVICE_NAME }, active);
  },
});

createGauge({
  name: 'database_connections_total',
  help: 'Database connections open in the pool (active + idle)',
  labelNames: ['service'] as const,
  collect() {
    let total = 0;
    for (const pool of pools) total += pool.totalCount;
    this.set({ service: SERVICE_NAME }, total);
  },
});

const queryDuration = createHistogram({
  name: 'database_query_duration_seconds',
  help: 'Database query duration in seconds',
  labelNames: ['service', 'operation', 'success'] as const,
  buckets: [0.001, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
});

export type Queryable = Pick<PoolClient, 'query'>;

/** Thin wrapper around a pg Pool: one database per service (database-per-service pattern). */
export class Database {
  readonly pool: Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({ connectionString, max: 10, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 5_000 });
    this.pool.on('error', (error) => logger.error('db.pool.error', 'Idle database client error', { error }));
    pools.add(this.pool);
  }

  /**
   * Runs a query and logs it (DEBUG) with its duration. `operation` is a short
   * label such as "orders.insert" used in logs and metrics.
   */
  async query<T extends QueryResultRow = QueryResultRow>(
    operation: string,
    text: string,
    params: unknown[] = [],
    client: Queryable = this.pool,
  ): Promise<QueryResult<T>> {
    const startedAt = process.hrtime.bigint();
    try {
      const result = await client.query<T>(text, params);
      const seconds = Number(process.hrtime.bigint() - startedAt) / 1e9;
      queryDuration.observe({ service: SERVICE_NAME, operation, success: 'true' }, seconds);
      logger.debug('db.query', `Database query ${operation}`, {
        operation,
        rowCount: result.rowCount,
        durationMs: Math.round(seconds * 1000),
      });
      return result;
    } catch (error) {
      const seconds = Number(process.hrtime.bigint() - startedAt) / 1e9;
      queryDuration.observe({ service: SERVICE_NAME, operation, success: 'false' }, seconds);
      logger.error('db.query.failed', `Database query ${operation} failed`, { operation, error });
      throw error;
    }
  }

  async transaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  /** Waits for the database container to accept connections (startup ordering). */
  async waitUntilReady(maxAttempts = 30, delayMs = 2000): Promise<void> {
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        await this.pool.query('SELECT 1');
        logger.info('db.connected', 'Connected to database', { attempt });
        return;
      } catch (error) {
        logger.warn('db.connect.retry', `Database not ready (attempt ${attempt}/${maxAttempts})`, { error });
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }
    throw new Error('Database is not reachable');
  }

  async migrate(schemaSql: string): Promise<void> {
    // advisory lock: safe if several replicas start at the same time
    await this.transaction(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(424242)');
      await client.query(schemaSql);
    });
    logger.info('db.migrated', 'Database schema is up to date', {});
  }

  async healthCheck(): Promise<boolean> {
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    pools.delete(this.pool);
    await this.pool.end();
  }
}

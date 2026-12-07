import { runWithContext } from './context';
import { Database, Queryable } from './db';
import { logger } from './logger';
import { MessageBroker, MessageEnvelope, buildEnvelope } from './messaging';

/**
 * Transactional outbox.
 *
 * Messages are written in the same database transaction as the state change
 * (e.g. "payment COMPLETED" + "payment.completed event"), then a relay publishes
 * them to RabbitMQ. If RabbitMQ is down the messages stay in the outbox and are
 * published as soon as it comes back: no lost events, no dual-write problem.
 * This is also how fallbacks "queue X for later processing".
 */
export const OUTBOX_SCHEMA = `
CREATE TABLE IF NOT EXISTS outbox (
  id            BIGSERIAL PRIMARY KEY,
  destination_kind TEXT NOT NULL CHECK (destination_kind IN ('event', 'queue')),
  destination   TEXT NOT NULL,
  envelope      JSONB NOT NULL,
  attempts      INTEGER NOT NULL DEFAULT 0,
  last_error    TEXT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  published_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS outbox_unpublished_idx ON outbox (id) WHERE published_at IS NULL;
`;

interface OutboxRow {
  id: number;
  destination_kind: 'event' | 'queue';
  destination: string;
  envelope: MessageEnvelope;
}

export class Outbox {
  private timer?: NodeJS.Timeout;
  private running = false;
  private rerun = false;

  constructor(
    private readonly db: Database,
    private readonly broker: MessageBroker,
    private readonly intervalMs = 2000,
  ) {}

  /** Adds a domain event to the outbox inside the caller's transaction. */
  async addEvent<T>(client: Queryable, type: string, data: T): Promise<MessageEnvelope<T>> {
    return this.add(client, 'event', type, type, data);
  }

  /** Adds a command for a work queue (e.g. payment.requests) inside the caller's transaction. */
  async addToQueue<T>(client: Queryable, queue: string, type: string, data: T): Promise<MessageEnvelope<T>> {
    return this.add(client, 'queue', queue, type, data);
  }

  private async add<T>(
    client: Queryable,
    kind: 'event' | 'queue',
    destination: string,
    type: string,
    data: T,
  ): Promise<MessageEnvelope<T>> {
    const envelope = buildEnvelope(type, data);
    await this.db.query(
      'outbox.insert',
      'INSERT INTO outbox (destination_kind, destination, envelope) VALUES ($1, $2, $3)',
      [kind, destination, JSON.stringify(envelope)],
      client,
    );
    return envelope;
  }

  start(): void {
    this.timer = setInterval(() => this.flush(), this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  /** Publishes pending messages now (call after committing a transaction). */
  flush(): void {
    if (this.running) {
      this.rerun = true;
      return;
    }
    this.running = true;
    void this.publishPending()
      .catch((error) => logger.warn('outbox.flush.failed', 'Outbox relay iteration failed', { error }))
      .finally(() => {
        this.running = false;
        if (this.rerun) {
          this.rerun = false;
          this.flush();
        }
      });
  }

  private async publishPending(): Promise<void> {
    if (!this.broker.connected) return;
    for (;;) {
      // FOR UPDATE SKIP LOCKED: when the service runs several replicas (Phase 7),
      // each relay locks its own batch instead of all of them publishing the same rows.
      const { fetched, failed } = await this.db.transaction(async (client) => {
        const { rows } = await this.db.query<OutboxRow>(
          'outbox.fetch_pending',
          `SELECT id, destination_kind, destination, envelope FROM outbox
           WHERE published_at IS NULL ORDER BY id LIMIT 50 FOR UPDATE SKIP LOCKED`,
          [],
          client,
        );
        for (const row of rows) {
          try {
            await runWithContext({ correlationId: row.envelope.correlationId }, () =>
              this.broker.publishEnvelope({ kind: row.destination_kind, name: row.destination }, row.envelope),
            );
            await this.db.query('outbox.mark_published', 'UPDATE outbox SET published_at = now() WHERE id = $1', [row.id], client);
          } catch (error) {
            await this.db.query(
              'outbox.mark_failed',
              'UPDATE outbox SET attempts = attempts + 1, last_error = $2 WHERE id = $1',
              [row.id, error instanceof Error ? error.message : String(error)],
              client,
            );
            logger.warn('outbox.publish.failed', 'Could not publish outbox message, will retry', {
              correlationId: row.envelope.correlationId,
              messageType: row.envelope.type,
              error,
            });
            return { fetched: rows.length, failed: true };
          }
        }
        return { fetched: rows.length, failed: false };
      });
      if (failed || fetched < 50) return;
    }
  }
}

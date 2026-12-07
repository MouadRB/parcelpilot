import { SERVICE_NAME, envInt } from './config';
import { runWithContext } from './context';
import { Database, Queryable } from './db';
import { logger } from './logger';
import { MessageBroker, MessageEnvelope, buildEnvelope } from './messaging';
import { createCounter } from './metrics';

/**
 * Transactional outbox.
 *
 * Messages are written in the same database transaction as the state change
 * (e.g. "payment COMPLETED" + "payment.completed event"), then a relay publishes
 * them to RabbitMQ. If RabbitMQ is down the messages stay in the outbox and are
 * published as soon as it comes back: no lost events, no dual-write problem.
 * This is also how fallbacks "queue X for later processing".
 *
 * A message that fails to publish is retried with exponential backoff
 * (`next_attempt_at`), so it never blocks the messages behind it, and is parked
 * (`parked_at`, ERROR log, `outbox_messages_parked_total`) after `maxAttempts`.
 * Re-publish parked messages with:
 *   UPDATE outbox SET parked_at = NULL, next_attempt_at = NULL, attempts = 0 WHERE parked_at IS NOT NULL;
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
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ;
ALTER TABLE outbox ADD COLUMN IF NOT EXISTS parked_at TIMESTAMPTZ;
`;

const BATCH_SIZE = 50;

const parkedTotal = createCounter({
  name: 'outbox_messages_parked_total',
  help: 'Outbox messages given up after too many failed publish attempts (need a manual re-publish)',
  labelNames: ['service', 'type'] as const,
});

interface OutboxRow {
  id: number;
  destination_kind: 'event' | 'queue';
  destination: string;
  envelope: MessageEnvelope;
  attempts: number;
}

export interface OutboxOptions {
  /** Relay polling interval (flush() also publishes right after a commit). */
  intervalMs?: number;
  /** Failed publish attempts before a message is parked. */
  maxAttempts?: number;
  /** First retry delay; doubles at each attempt. */
  baseBackoffMs?: number;
  maxBackoffMs?: number;
}

export class Outbox {
  private timer?: NodeJS.Timeout;
  private running = false;
  private rerun = false;
  private readonly intervalMs: number;
  private readonly maxAttempts: number;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;

  constructor(
    private readonly db: Database,
    private readonly broker: MessageBroker,
    options: OutboxOptions = {},
  ) {
    this.intervalMs = options.intervalMs ?? 2000;
    this.maxAttempts = options.maxAttempts ?? envInt('OUTBOX_MAX_ATTEMPTS', 15);
    this.baseBackoffMs = options.baseBackoffMs ?? 2000;
    this.maxBackoffMs = options.maxBackoffMs ?? 5 * 60_000;
  }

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
    void this.relay()
      .catch((error) => logger.warn('outbox.flush.failed', 'Outbox relay iteration failed', { error }))
      .finally(() => {
        this.running = false;
        if (this.rerun) {
          this.rerun = false;
          this.flush();
        }
      });
  }

  /** One relay pass: publishes every message that is due. Exposed for tests; use flush() otherwise. */
  async relay(): Promise<void> {
    if (!this.broker.connected) return;
    for (;;) {
      // FOR UPDATE SKIP LOCKED: when the service runs several replicas (Phase 7),
      // each relay locks its own batch instead of all of them publishing the same rows.
      // Rows waiting for their backoff are skipped, so they never block the others.
      const { fetched, failed } = await this.db.transaction(async (client) => {
        const { rows } = await this.db.query<OutboxRow>(
          'outbox.fetch_pending',
          `SELECT id, destination_kind, destination, envelope, attempts FROM outbox
           WHERE published_at IS NULL AND parked_at IS NULL
             AND (next_attempt_at IS NULL OR next_attempt_at <= now())
           ORDER BY id LIMIT ${BATCH_SIZE} FOR UPDATE SKIP LOCKED`,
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
            await this.recordFailure(client, row, error);
            // the broker is probably struggling: stop this pass, the next one resumes
            return { fetched: rows.length, failed: true };
          }
        }
        return { fetched: rows.length, failed: false };
      });
      if (failed || fetched < BATCH_SIZE) return;
    }
  }

  private async recordFailure(client: Queryable, row: OutboxRow, error: unknown): Promise<void> {
    const attempts = row.attempts + 1;
    const message = error instanceof Error ? error.message : String(error);
    const meta = { correlationId: row.envelope.correlationId, messageType: row.envelope.type, attempts, error };
    if (attempts >= this.maxAttempts) {
      await this.db.query(
        'outbox.park',
        'UPDATE outbox SET attempts = $2, last_error = $3, parked_at = now() WHERE id = $1',
        [row.id, attempts, message],
        client,
      );
      parkedTotal.inc({ service: SERVICE_NAME, type: row.envelope.type });
      logger.error('outbox.message.parked', `Giving up publishing ${row.envelope.type} after ${attempts} attempts`, meta);
      return;
    }
    const delayMs = Math.min(this.baseBackoffMs * 2 ** (attempts - 1), this.maxBackoffMs);
    await this.db.query(
      'outbox.mark_failed',
      `UPDATE outbox SET attempts = $2, last_error = $3, next_attempt_at = now() + make_interval(secs => $4) WHERE id = $1`,
      [row.id, attempts, message, delayMs / 1000],
      client,
    );
    logger.warn('outbox.publish.failed', 'Could not publish outbox message, will retry', { ...meta, retryInMs: delayMs });
  }
}

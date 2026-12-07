import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PostgreSqlContainer, StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { Database } from '../src/db';
import type { MessageBroker, MessageEnvelope } from '../src/messaging';
import { OUTBOX_SCHEMA, Outbox } from '../src/outbox';

/** Transactional outbox relay against a real PostgreSQL and a scripted fake broker. */
let container: StartedPostgreSqlContainer;
let db: Database;

/** Fake broker: records published message types, fails the types listed in `failing`. */
class FakeBroker {
  connected = true;
  readonly published: string[] = [];
  failing = new Set<string>();
  async publishEnvelope(_destination: unknown, envelope: MessageEnvelope): Promise<void> {
    if (this.failing.has(envelope.type)) throw new Error(`broker rejected ${envelope.type}`);
    this.published.push(envelope.type);
  }
}

let broker: FakeBroker;
const outbox = (maxAttempts = 3) => new Outbox(db, broker as unknown as MessageBroker, { maxAttempts, baseBackoffMs: 60_000 });

async function enqueue(...types: string[]): Promise<void> {
  const writer = outbox();
  await db.transaction(async (client) => {
    for (const type of types) await writer.addEvent(client, type, { n: type });
  });
}

const row = async (type: string) =>
  (
    await db.query<{ attempts: number; parked: boolean; waiting: boolean; published: boolean }>(
      'test.row',
      `SELECT attempts, parked_at IS NOT NULL AS parked, next_attempt_at > now() AS waiting, published_at IS NOT NULL AS published
       FROM outbox WHERE envelope->>'type' = $1`,
      [type],
    )
  ).rows[0]!;

/** Simulates the passing of the backoff delay. */
const makeDue = () => db.query('test.due', 'UPDATE outbox SET next_attempt_at = now() WHERE next_attempt_at IS NOT NULL');

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start();
  db = new Database(container.getConnectionUri());
  await db.migrate(OUTBOX_SCHEMA);
  await db.migrate(OUTBOX_SCHEMA); // re-running the migration (service restart) is a no-op
}, 120_000);

afterAll(async () => {
  await db?.close();
  await container?.stop();
});

beforeEach(async () => {
  broker = new FakeBroker();
  await db.query('test.truncate', 'TRUNCATE outbox');
});

describe('Outbox relay', () => {
  it('publishes pending messages in order and marks them published', async () => {
    await enqueue('a.one', 'a.two', 'a.three');
    await outbox().relay();
    expect(broker.published).toEqual(['a.one', 'a.two', 'a.three']);
    expect((await row('a.two')).published).toBe(true);
  });

  it('publishes nothing while the broker is disconnected', async () => {
    await enqueue('a.one');
    broker.connected = false;
    await outbox().relay();
    expect((await row('a.one')).attempts).toBe(0);
  });

  it('a failing message backs off and no longer blocks the messages behind it', async () => {
    await enqueue('poison', 'next.one', 'next.two');
    broker.failing.add('poison');

    await outbox().relay(); // poison fails: pass stops
    expect(broker.published).toEqual([]);
    expect(await row('poison')).toMatchObject({ attempts: 1, waiting: true, parked: false });

    await outbox().relay(); // poison is waiting for its backoff: the others go through
    expect(broker.published).toEqual(['next.one', 'next.two']);
  });

  it('parks a message after maxAttempts and retries it before that', async () => {
    await enqueue('poison');
    broker.failing.add('poison');
    for (let i = 0; i < 3; i++) {
      await outbox(3).relay();
      await makeDue();
    }
    expect(await row('poison')).toMatchObject({ attempts: 3, parked: true, published: false });

    broker.failing.clear();
    await outbox(3).relay(); // parked: left alone until re-published manually
    expect(broker.published).toEqual([]);
  });

  it('a message that recovers before maxAttempts is published', async () => {
    await enqueue('flaky');
    broker.failing.add('flaky');
    await outbox().relay();
    broker.failing.clear();
    await makeDue();
    await outbox().relay();
    expect(broker.published).toEqual(['flaky']);
  });
});

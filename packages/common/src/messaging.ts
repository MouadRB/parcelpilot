import crypto from 'node:crypto';
import amqp, { ConfirmChannel, ConsumeMessage, Options } from 'amqplib';
import { SERVICE_NAME } from './config';
import { getCorrelationId, runWithContext } from './context';
import { logger } from './logger';
import { createCounter, createGauge } from './metrics';

/**
 * RabbitMQ messaging (Phase 2 - asynchronous communication).
 *
 * Topology:
 *  - `ecommerce.events` topic exchange: domain events (routing key = event type)
 *  - work queues (payment.requests, notification.requests, shipping.requests):
 *    commands queued by fallbacks for later processing
 *  - every consumed queue gets `<queue>.retry` (TTL + dead-letter back to the
 *    queue: delayed redelivery) and `<queue>.dlq` (poison messages)
 *
 * Publishing uses publisher confirms so "queued" really means "stored by the broker".
 */

export const EVENTS_EXCHANGE = 'ecommerce.events';

export interface MessageEnvelope<T = unknown> {
  messageId: string;
  type: string;
  occurredAt: string;
  source: string;
  correlationId: string;
  data: T;
}

export type MessageHandler<T = unknown> = (message: MessageEnvelope<T>) => Promise<void>;

export interface ConsumerOptions<T = unknown> {
  queue: string;
  /** Event types (routing keys) bound from the events exchange. */
  bindings?: string[];
  /** Routing keys that must NOT be bound (cleans up after a configuration change). */
  unbind?: string[];
  handler: MessageHandler<T>;
  maxRetries?: number;
  retryDelayMs?: number;
}

/** Throw from a handler to send the message straight to the DLQ (no retry). */
export class NonRetryableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NonRetryableError';
  }
}

type AmqpConnection = Awaited<ReturnType<typeof amqp.connect>>;

const publishedTotal = createCounter({
  name: 'messages_published_total',
  help: 'Messages published to RabbitMQ',
  labelNames: ['service', 'destination', 'type'] as const,
});

const consumedTotal = createCounter({
  name: 'messages_consumed_total',
  help: 'Messages consumed from RabbitMQ by outcome (success, retry, dead_letter)',
  labelNames: ['service', 'queue', 'type', 'outcome'] as const,
});

const PUBLISH_TIMEOUT_MS = 5000;

export function buildEnvelope<T>(type: string, data: T): MessageEnvelope<T> {
  return {
    messageId: crypto.randomUUID(),
    type,
    occurredAt: new Date().toISOString(),
    source: SERVICE_NAME,
    correlationId: getCorrelationId() ?? crypto.randomUUID(),
    data,
  };
}

export class MessageBroker {
  private connection?: AmqpConnection;
  private channel?: ConfirmChannel;
  private readonly consumers: ConsumerOptions<any>[] = [];
  private readonly workQueues = new Set<string>();
  private reconnectTimer?: NodeJS.Timeout;
  private connecting = false;
  private stopped = false;

  constructor(private readonly url: string) {
    const broker = this;
    createGauge({
      name: 'rabbitmq_messages_pending',
      help: 'Messages waiting in the RabbitMQ queues consumed by this service',
      labelNames: ['service', 'queue'] as const,
      async collect() {
        const channel = broker.channel;
        if (!channel) return;
        for (const consumer of broker.consumers) {
          try {
            const { messageCount } = await channel.checkQueue(consumer.queue);
            this.set({ service: SERVICE_NAME, queue: consumer.queue }, messageCount);
          } catch {
            // channel being recycled; next scrape will report
          }
        }
      },
    });
  }

  get connected(): boolean {
    return this.channel !== undefined;
  }

  /** Starts connecting in the background; the service runs (degraded) until RabbitMQ is reachable. */
  start(): void {
    this.stopped = false;
    void this.connect();
  }

  /** Registers a consumer; it is (re)attached on every (re)connection. */
  async consume<T>(options: ConsumerOptions<T>): Promise<void> {
    this.consumers.push(options);
    if (this.channel) await this.setupConsumer(this.channel, options);
  }

  async publishEvent<T>(type: string, data: T): Promise<MessageEnvelope<T>> {
    const envelope = buildEnvelope(type, data);
    await this.publishEnvelope({ kind: 'event', name: type }, envelope);
    return envelope;
  }

  async sendToQueue<T>(queue: string, type: string, data: T): Promise<MessageEnvelope<T>> {
    const envelope = buildEnvelope(type, data);
    await this.publishEnvelope({ kind: 'queue', name: queue }, envelope);
    return envelope;
  }

  /** Publishes a pre-built envelope (used by the transactional outbox relay). */
  async publishEnvelope(destination: { kind: 'event' | 'queue'; name: string }, envelope: MessageEnvelope): Promise<void> {
    const channel = this.channel;
    if (!channel) throw new Error('RabbitMQ is not connected');

    if (destination.kind === 'queue' && !this.workQueues.has(destination.name)) {
      await channel.assertQueue(destination.name, { durable: true });
      this.workQueues.add(destination.name);
    }

    const exchange = destination.kind === 'event' ? EVENTS_EXCHANGE : '';
    const routingKey = destination.kind === 'event' ? envelope.type : destination.name;
    const options: Options.Publish = {
      persistent: true,
      contentType: 'application/json',
      messageId: envelope.messageId,
      correlationId: envelope.correlationId,
      type: envelope.type,
      appId: SERVICE_NAME,
      timestamp: Math.floor(Date.now() / 1000),
      headers: { 'x-correlation-id': envelope.correlationId },
    };

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timed out waiting for RabbitMQ publisher confirm')), PUBLISH_TIMEOUT_MS);
      channel.publish(exchange, routingKey, Buffer.from(JSON.stringify(envelope)), options, (error) => {
        clearTimeout(timer);
        if (error) reject(error instanceof Error ? error : new Error(String(error)));
        else resolve();
      });
    });

    publishedTotal.inc({ service: SERVICE_NAME, destination: destination.name, type: envelope.type });
    logger.info('message.published', `Published ${envelope.type} to ${destination.kind} ${destination.name}`, {
      correlationId: envelope.correlationId,
      messageType: envelope.type,
      messageId: envelope.messageId,
      destination: destination.name,
    });
  }

  async close(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    try {
      await this.channel?.close();
      await this.connection?.close();
    } catch {
      // already closed
    }
    this.channel = undefined;
    this.connection = undefined;
  }

  // ------------------------------------------------------------------ internals
  private async connect(): Promise<void> {
    if (this.connecting || this.stopped) return;
    this.connecting = true;
    let connection: AmqpConnection | undefined;
    try {
      connection = await amqp.connect(this.url, { clientProperties: { connection_name: SERVICE_NAME } });
      connection.on('error', (error) => {
        logger.warn('rabbitmq.connection.error', 'RabbitMQ connection error', { error });
      });
      connection.on('close', () => this.handleDisconnect('connection closed'));

      const channelOwner = connection;
      const channel = await connection.createConfirmChannel();
      channel.on('error', (error) => {
        logger.warn('rabbitmq.channel.error', 'RabbitMQ channel error', { error });
      });
      channel.on('close', () => {
        // a closed channel is unusable: recycle the whole connection
        if (this.channel === channel) channelOwner.close().catch(() => undefined);
      });

      await channel.assertExchange(EVENTS_EXCHANGE, 'topic', { durable: true });
      await channel.prefetch(10);
      this.workQueues.clear();
      for (const consumer of this.consumers) await this.setupConsumer(channel, consumer);

      this.connection = connection;
      this.channel = channel;
      logger.info('rabbitmq.connected', 'Connected to RabbitMQ', { consumers: this.consumers.map((c) => c.queue) });
    } catch (error) {
      logger.warn('rabbitmq.connect.failed', 'Could not connect to RabbitMQ, retrying in 5s', { error });
      connection?.close().catch(() => undefined);
      this.scheduleReconnect();
    } finally {
      this.connecting = false;
    }
  }

  private handleDisconnect(reason: string): void {
    if (!this.channel && !this.connection) return;
    this.channel = undefined;
    this.connection = undefined;
    if (this.stopped) return;
    logger.warn('rabbitmq.disconnected', `RabbitMQ ${reason}, reconnecting`, {});
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.stopped) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => void this.connect(), 5000);
  }

  private async setupConsumer(channel: ConfirmChannel, options: ConsumerOptions<any>): Promise<void> {
    const { queue } = options;
    const retryDelayMs = options.retryDelayMs ?? 10_000;
    await channel.assertQueue(queue, { durable: true });
    await channel.assertQueue(`${queue}.retry`, {
      durable: true,
      arguments: {
        'x-message-ttl': retryDelayMs,
        'x-dead-letter-exchange': '',
        'x-dead-letter-routing-key': queue,
      },
    });
    await channel.assertQueue(`${queue}.dlq`, { durable: true });
    for (const key of options.unbind ?? []) await channel.unbindQueue(queue, EVENTS_EXCHANGE, key);
    for (const key of options.bindings ?? []) await channel.bindQueue(queue, EVENTS_EXCHANGE, key);
    this.workQueues.add(queue);

    await channel.consume(queue, (message) => {
      if (message) void this.handleMessage(channel, options, message);
    });
    logger.info('rabbitmq.consumer.started', `Consuming ${queue}`, { queue, bindings: options.bindings ?? [] });
  }

  private async handleMessage(channel: ConfirmChannel, options: ConsumerOptions<any>, message: ConsumeMessage): Promise<void> {
    const { queue } = options;
    const maxRetries = options.maxRetries ?? 5;
    const retryCount = Number(message.properties.headers?.['x-retry-count'] ?? 0);

    let envelope: MessageEnvelope;
    try {
      envelope = JSON.parse(message.content.toString('utf8')) as MessageEnvelope;
      if (!envelope || typeof envelope.type !== 'string') throw new Error('missing message type');
    } catch (error) {
      logger.error('message.invalid', `Invalid message on ${queue}, moving to DLQ`, { queue, error });
      await this.forward(channel, `${queue}.dlq`, message, retryCount);
      this.ack(channel, message);
      return;
    }

    const correlationId = envelope.correlationId ?? message.properties.correlationId ?? crypto.randomUUID();
    await runWithContext({ correlationId }, async () => {
      const meta = { queue, messageType: envelope.type, messageId: envelope.messageId, retryCount };
      logger.info('message.received', `Received ${envelope.type} from ${queue}`, meta);
      try {
        await options.handler(envelope);
        this.ack(channel, message);
        consumedTotal.inc({ service: SERVICE_NAME, queue, type: envelope.type, outcome: 'success' });
        logger.info('message.processed', `Processed ${envelope.type}`, meta);
      } catch (error) {
        const deadLetter = error instanceof NonRetryableError || retryCount >= maxRetries;
        try {
          await this.forward(channel, deadLetter ? `${queue}.dlq` : `${queue}.retry`, message, retryCount + 1);
          this.ack(channel, message);
        } catch (forwardError) {
          // could not park it: let RabbitMQ redeliver later
          logger.error('message.forward.failed', 'Could not move message to retry/DLQ, requeueing', { ...meta, error: forwardError });
          try {
            channel.nack(message, false, true);
          } catch {
            // channel already gone; the broker redelivers unacked messages
          }
          return;
        }
        consumedTotal.inc({ service: SERVICE_NAME, queue, type: envelope.type, outcome: deadLetter ? 'dead_letter' : 'retry' });
        if (deadLetter) {
          logger.error('message.dead_lettered', `Giving up on ${envelope.type} after ${retryCount} retries`, { ...meta, error });
        } else {
          logger.warn('message.retry_scheduled', `Processing ${envelope.type} failed, retrying later`, {
            ...meta,
            retryDelayMs: options.retryDelayMs ?? 10_000,
            error,
          });
        }
      }
    });
  }

  private forward(channel: ConfirmChannel, queue: string, message: ConsumeMessage, retryCount: number): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      channel.sendToQueue(
        queue,
        message.content,
        {
          persistent: true,
          contentType: message.properties.contentType,
          messageId: message.properties.messageId,
          correlationId: message.properties.correlationId,
          type: message.properties.type,
          appId: message.properties.appId,
          timestamp: message.properties.timestamp,
          headers: { ...message.properties.headers, 'x-retry-count': retryCount },
        },
        (error) => (error ? reject(error instanceof Error ? error : new Error(String(error))) : resolve()),
      );
    });
  }

  private ack(channel: ConfirmChannel, message: ConsumeMessage): void {
    try {
      channel.ack(message);
    } catch {
      // channel closed: the broker will redeliver, consumers are idempotent
    }
  }
}

import { Database, Outbox, SERVICE_NAME, conflict, createCounter, createHistogram, logger, notFound } from '@ecom/common';
import { ChaosController, PaymentMethod, authorize } from './gateway';
import { Payment, PaymentRepository } from './repository';

export const paymentsProcessedTotal = createCounter({
  name: 'payments_processed_total',
  help: 'Payments processed by final status and source (api = synchronous, queue = deferred fallback)',
  labelNames: ['service', 'status', 'source'] as const,
});
export const paymentAmountTotal = createCounter({
  name: 'payment_amount_total',
  help: 'Revenue: total amount of completed payments',
  labelNames: ['service', 'currency'] as const,
});
const paymentRefundsTotal = createCounter({
  name: 'payment_refunds_total',
  help: 'Refunded payments',
  labelNames: ['service'] as const,
});
const paymentProcessingDuration = createHistogram({
  name: 'payment_processing_duration_seconds',
  help: 'Time spent authorizing a payment with the (simulated) gateway',
  labelNames: ['service', 'source'] as const,
  buckets: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 15],
});

export interface PaymentRequest {
  orderId: string;
  customerId: string;
  amount: number;
  currency: string;
  paymentMethod: PaymentMethod;
}

export type PaymentSource = 'api' | 'queue';

const eventFor = (payment: Payment) =>
  payment.status === 'COMPLETED'
    ? {
        type: 'payment.completed',
        data: {
          paymentId: payment.id,
          orderId: payment.orderId,
          customerId: payment.customerId,
          amount: payment.amount,
          currency: payment.currency,
          transactionRef: payment.transactionRef,
        },
      }
    : {
        type: 'payment.failed',
        data: {
          paymentId: payment.id,
          orderId: payment.orderId,
          customerId: payment.customerId,
          amount: payment.amount,
          currency: payment.currency,
          reason: payment.failureReason,
        },
      };

export class PaymentService {
  constructor(
    private readonly db: Database,
    private readonly payments: PaymentRepository,
    private readonly outbox: Outbox,
    private readonly chaos: ChaosController,
  ) {}

  /**
   * Charges an order exactly once. A replay (retry after a timeout, or the
   * deferred queue processing a payment that eventually succeeded) returns the
   * existing payment. Queue replays re-emit the outcome event so the Order
   * Service can resume orders that are waiting in PENDING_PAYMENT.
   */
  async process(request: PaymentRequest, source: PaymentSource): Promise<{ payment: Payment; replay: boolean }> {
    const existing = await this.payments.findByOrderId(request.orderId);
    if (existing) {
      if (source === 'queue' && existing.status !== 'REFUNDED') await this.reemit(existing);
      logger.info('payment.replayed', 'Payment already processed for this order (idempotent replay)', {
        orderId: request.orderId,
        paymentId: existing.id,
        paymentStatus: existing.status,
      });
      return { payment: existing, replay: true };
    }

    const timer = paymentProcessingDuration.startTimer({ service: SERVICE_NAME, source });
    await this.chaos.apply();
    const decision = authorize(request.paymentMethod, request.amount);
    timer();

    const inserted = await this.db.transaction(async (client) => {
      const payment = await this.payments.insertIfAbsent(client, {
        orderId: request.orderId,
        customerId: request.customerId,
        amount: request.amount,
        currency: request.currency,
        status: decision.approved ? 'COMPLETED' : 'FAILED',
        method: request.paymentMethod.type,
        failureReason: decision.approved ? null : decision.reason,
        source,
      });
      if (payment) {
        const event = eventFor(payment);
        await this.outbox.addEvent(client, event.type, event.data);
      }
      return payment;
    });

    if (!inserted) {
      // a concurrent call for the same order won the race
      const winner = await this.payments.findByOrderId(request.orderId);
      if (!winner) throw new Error('Payment vanished after conflict');
      return { payment: winner, replay: true };
    }
    this.outbox.flush();

    paymentsProcessedTotal.inc({ service: SERVICE_NAME, status: inserted.status, source });
    if (inserted.status === 'COMPLETED') {
      paymentAmountTotal.inc({ service: SERVICE_NAME, currency: inserted.currency }, inserted.amount);
      logger.info('payment.completed', 'Payment completed', {
        orderId: inserted.orderId,
        customerId: inserted.customerId,
        paymentId: inserted.id,
        amount: inserted.amount,
        source,
      });
    } else {
      logger.warn('payment.declined', `Payment declined: ${inserted.failureReason}`, {
        orderId: inserted.orderId,
        customerId: inserted.customerId,
        paymentId: inserted.id,
        amount: inserted.amount,
        reason: inserted.failureReason,
        source,
      });
    }
    return { payment: inserted, replay: false };
  }

  /** Refunds a completed payment (order cancelled). Idempotent. */
  async refund(orderId: string): Promise<Payment> {
    const result = await this.db.transaction(async (client) => {
      const refunded = await this.payments.markRefunded(client, orderId);
      if (refunded) {
        await this.outbox.addEvent(client, 'payment.refunded', {
          paymentId: refunded.id,
          orderId: refunded.orderId,
          customerId: refunded.customerId,
          amount: refunded.amount,
          currency: refunded.currency,
        });
      }
      return refunded;
    });
    if (result) {
      this.outbox.flush();
      paymentRefundsTotal.inc({ service: SERVICE_NAME });
      logger.info('payment.refunded', 'Payment refunded', { orderId, paymentId: result.id, amount: result.amount });
      return result;
    }
    const existing = await this.payments.findByOrderId(orderId);
    if (!existing) throw notFound('Payment for order', orderId);
    if (existing.status === 'REFUNDED') return existing;
    throw conflict('PAYMENT_NOT_REFUNDABLE', `Payment is ${existing.status} and cannot be refunded`);
  }

  private async reemit(payment: Payment): Promise<void> {
    const event = eventFor(payment);
    await this.db.transaction((client) => this.outbox.addEvent(client, event.type, event.data));
    this.outbox.flush();
  }
}

import NodeCache from 'node-cache';
import {
  SERVICE_NAME,
  ServiceClient,
  UpstreamError,
  createCounter,
  envInt,
  fallbackExecutionsTotal,
  getCorrelationId,
  logger,
  serviceUnavailable,
  unprocessable,
} from '@ecom/common';
import { Channel, Notification, NotificationRepository } from './repository';

export const NOTIFICATION_TYPES = [
  'ORDER_PLACED',
  'PAYMENT_COMPLETED',
  'PAYMENT_PENDING',
  'PAYMENT_FAILED',
  'PAYMENT_REFUNDED',
  'ORDER_SHIPPED',
  'ORDER_DELIVERED',
  'ORDER_CANCELLED',
  'ORDER_FAILED',
] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

export interface NotificationRequest {
  type: NotificationType;
  customerId: string;
  orderId?: string | null;
  data?: Record<string, unknown>;
}

const notificationsSentTotal = createCounter({
  name: 'notifications_sent_total',
  help: 'Notifications sent by type and channel',
  labelNames: ['service', 'type', 'channel'] as const,
});
const notificationsDuplicateTotal = createCounter({
  name: 'notifications_duplicate_total',
  help: 'Duplicate notification requests ignored (at-least-once delivery)',
  labelNames: ['service', 'type'] as const,
});

interface CustomerDto {
  id: string;
  firstName: string;
  email: string;
  phone: string | null;
}

const money = (value: unknown, currency: unknown) =>
  typeof value === 'number' ? `${value.toFixed(2)} ${typeof currency === 'string' ? currency : 'USD'}` : '';

function render(type: NotificationType, firstName: string, orderId: string | null | undefined, data: Record<string, unknown>) {
  const ref = orderId ? `#${orderId.slice(0, 8)}` : '';
  const amount = money(data.totalAmount ?? data.amount, data.currency);
  switch (type) {
    case 'ORDER_PLACED':
      return { subject: `Order ${ref} received`, body: `Hi ${firstName}, we received your order ${ref} (${amount}).` };
    case 'PAYMENT_COMPLETED':
      return { subject: `Payment confirmed for ${ref}`, body: `Hi ${firstName}, your payment of ${amount} was successful.` };
    case 'PAYMENT_PENDING':
      return {
        subject: `Order ${ref}: payment pending`,
        body: `Hi ${firstName}, your order ${ref} is confirmed. Your payment of ${amount} will be processed shortly.`,
      };
    case 'PAYMENT_FAILED':
      return { subject: `Payment failed for ${ref}`, body: `Hi ${firstName}, your payment for order ${ref} was declined (${String(data.reason ?? 'declined')}).` };
    case 'PAYMENT_REFUNDED':
      return { subject: `Refund for ${ref}`, body: `Hi ${firstName}, ${amount} has been refunded.` };
    case 'ORDER_SHIPPED':
      return {
        subject: `Order ${ref} shipped`,
        body: `Hi ${firstName}, your order ${ref} is on its way with ${String(data.carrier ?? 'our carrier')} (tracking ${String(data.trackingNumber ?? '-')}).`,
      };
    case 'ORDER_DELIVERED':
      return { subject: `Order ${ref} delivered`, body: `Hi ${firstName}, your order ${ref} has been delivered.` };
    case 'ORDER_CANCELLED':
      return { subject: `Order ${ref} cancelled`, body: `Hi ${firstName}, your order ${ref} has been cancelled.` };
    case 'ORDER_FAILED':
      return { subject: `Order ${ref} could not be completed`, body: `Hi ${firstName}, unfortunately your order ${ref} failed (${String(data.reason ?? 'error')}).` };
  }
}

export class Notifier {
  /** Phase 5 fallback: last known customer contact data. */
  private readonly contacts = new NodeCache({ stdTTL: envInt('CUSTOMER_CACHE_TTL_SECONDS', 3600), useClones: true });
  private readonly sendDelayMs = envInt('NOTIFICATION_SEND_DELAY_MS', 100);

  constructor(
    private readonly notifications: NotificationRepository,
    private readonly customers: ServiceClient,
  ) {}

  /** Sends the email (and SMS when a phone exists). Idempotent per (type, order, channel). */
  async send(request: NotificationRequest): Promise<Notification[]> {
    const customer = await this.getContact(request.customerId);
    const { subject, body } = render(request.type, customer.firstName, request.orderId, request.data ?? {});
    const channels: Array<{ channel: Channel; recipient: string }> = [{ channel: 'EMAIL', recipient: customer.email }];
    if (customer.phone) channels.push({ channel: 'SMS', recipient: customer.phone });

    const sent: Notification[] = [];
    for (const { channel, recipient } of channels) {
      const notification = await this.notifications.insertIfAbsent({
        customerId: request.customerId,
        orderId: request.orderId ?? null,
        type: request.type,
        channel,
        recipient,
        subject,
        body,
        status: 'SENT',
        correlationId: getCorrelationId() ?? null,
        dedupeKey: request.orderId ? `${request.type}:${request.orderId}:${channel}` : null,
      });
      if (!notification) {
        notificationsDuplicateTotal.inc({ service: SERVICE_NAME, type: request.type });
        logger.info('notification.duplicate', 'Notification already sent, ignoring duplicate', {
          orderId: request.orderId,
          notificationType: request.type,
          channel,
        });
        continue;
      }
      // simulated email/SMS provider call
      await new Promise((resolve) => setTimeout(resolve, this.sendDelayMs));
      notificationsSentTotal.inc({ service: SERVICE_NAME, type: request.type, channel });
      logger.info('notification.sent', `${channel} sent: ${subject}`, {
        notificationId: notification.id,
        customerId: request.customerId,
        orderId: request.orderId,
        notificationType: request.type,
        channel,
      });
      sent.push(notification);
    }
    return sent;
  }

  private async getContact(customerId: string): Promise<CustomerDto> {
    try {
      const customer = await this.customers.get<CustomerDto>(`/internal/customers/${customerId}`);
      this.contacts.set(customerId, customer);
      return customer;
    } catch (error) {
      if (error instanceof UpstreamError && error.unavailable) {
        const cached = this.contacts.get<CustomerDto>(customerId);
        if (cached) {
          fallbackExecutionsTotal.inc({ source: SERVICE_NAME, service: 'customer-service', fallback: 'cached_customer' });
          logger.warn('fallback.customer_cache', 'Customer service unavailable: using cached contact data', { customerId });
          return cached;
        }
        throw serviceUnavailable('CUSTOMER_SERVICE_UNAVAILABLE', 'Cannot resolve customer contact details right now');
      }
      if (error instanceof UpstreamError && error.statusCode === 404) {
        throw unprocessable('CUSTOMER_NOT_FOUND', `Customer ${customerId} does not exist`);
      }
      throw error;
    }
  }
}

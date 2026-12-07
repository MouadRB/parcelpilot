import { Router } from 'express';
import { z } from 'zod';
import {
  SERVICE_NAME,
  authenticate,
  canAccessCustomerResource,
  createCounter,
  forbidden,
  logger,
  notFound,
  paginationSchema,
  parseUuid,
  requireInternal,
  requirePermission,
} from '@ecom/common';
import { NOTIFICATION_TYPES, Notifier } from './notifier';
import { NotificationRepository } from './repository';

export const notificationRequestSchema = z.object({
  type: z.enum(NOTIFICATION_TYPES),
  customerId: z.string().uuid(),
  orderId: z.string().uuid().nullish(),
  data: z.record(z.unknown()).optional(),
});

const listSchema = paginationSchema.extend({
  customerId: z.string().uuid().optional(),
  orderId: z.string().uuid().optional(),
  type: z.string().max(50).optional(),
});

/** Alertmanager webhook payload (https://prometheus.io/docs/alerting/latest/configuration/#webhook_config). */
const alertmanagerSchema = z.object({
  status: z.string(),
  alerts: z.array(
    z.object({
      status: z.string(),
      labels: z.record(z.string()).default({}),
      annotations: z.record(z.string()).default({}),
      startsAt: z.string().optional(),
      endsAt: z.string().optional(),
    }),
  ),
});

const alertsReceivedTotal = createCounter({
  name: 'alerts_received_total',
  help: 'Prometheus alerts received from Alertmanager',
  labelNames: ['service', 'alertname', 'severity', 'status'] as const,
});

export function internalRouter(notifier: Notifier, notifications: NotificationRepository, onCallRecipient: string): Router {
  const router = Router();
  router.use(requireInternal);

  /** Synchronous notification (sync orchestration mode). */
  router.post('/notifications', async (req, res) => {
    const request = notificationRequestSchema.parse(req.body);
    const sent = await notifier.send(request);
    res.status(201).json({ data: sent });
  });

  /** Alertmanager webhook: pages the on-call engineer (simulated) for every alert. */
  router.post('/alerts', async (req, res) => {
    const payload = alertmanagerSchema.parse(req.body);
    for (const alert of payload.alerts) {
      const alertname = alert.labels.alertname ?? 'unknown';
      const severity = alert.labels.severity ?? 'none';
      alertsReceivedTotal.inc({ service: SERVICE_NAME, alertname, severity, status: alert.status });
      const meta = {
        alertname,
        severity,
        alertStatus: alert.status,
        alertLabels: JSON.stringify(alert.labels),
        summary: alert.annotations.summary,
        startsAt: alert.startsAt,
      };
      const subject = `[${alert.status.toUpperCase()}][${severity}] ${alertname}`;
      if (alert.status === 'firing' && severity === 'critical') logger.error('alert.received', subject, meta);
      else logger.warn('alert.received', subject, meta);
      await notifications.insertIfAbsent({
        customerId: null,
        orderId: null,
        type: 'ALERT',
        channel: 'ONCALL',
        recipient: onCallRecipient,
        subject,
        body: alert.annotations.description ?? alert.annotations.summary ?? alertname,
        status: 'SENT',
        correlationId: req.correlationId ?? null,
        dedupeKey: null,
      });
    }
    res.json({ received: payload.alerts.length });
  });

  return router;
}

export function publicRouter(notifications: NotificationRepository): Router {
  const router = Router();
  router.use(authenticate);

  router.get('/', requirePermission('notifications:read:own', 'notifications:read:all'), async (req, res) => {
    const filter = listSchema.parse(req.query);
    const user = req.user!;
    const customerId = user.role === 'customer' ? (user.customerId ?? '00000000-0000-0000-0000-000000000000') : filter.customerId;
    const result = await notifications.list({ ...filter, customerId });
    res.json({ ...result, limit: filter.limit, offset: filter.offset });
  });

  router.get('/:id', requirePermission('notifications:read:own', 'notifications:read:all'), async (req, res) => {
    const id = parseUuid(req.params.id);
    const notification = await notifications.findById(id);
    if (!notification) throw notFound('Notification', id);
    if (!canAccessCustomerResource(req.user!, notification.customerId, 'notifications:read:all', 'notifications:read:own')) {
      throw forbidden();
    }
    res.json(notification);
  });

  return router;
}

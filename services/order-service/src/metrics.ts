import { createCounter, createGauge } from '@ecom/common';

export const ordersCreatedTotal = createCounter({
  name: 'orders_created_total',
  help: 'Orders accepted (paid immediately or waiting for a deferred payment)',
  labelNames: ['service', 'status'] as const,
});

export const ordersFailedTotal = createCounter({
  name: 'orders_failed_total',
  help: 'Orders that failed, by reason',
  labelNames: ['service', 'reason'] as const,
});

export const ordersCancelledTotal = createCounter({
  name: 'orders_cancelled_total',
  help: 'Orders cancelled',
  labelNames: ['service'] as const,
});

export const orderItemsSoldTotal = createCounter({
  name: 'order_items_sold_total',
  help: 'Units sold per product (counted when the order is paid)',
  labelNames: ['service', 'product_id', 'product'] as const,
});

export const orderValueTotal = createCounter({
  name: 'order_value_total',
  help: 'Total value of paid orders',
  labelNames: ['service', 'currency'] as const,
});

export const ordersByStatus = createGauge({
  name: 'orders_by_status',
  help: 'Number of orders per status (from the database)',
  labelNames: ['service', 'status'] as const,
});

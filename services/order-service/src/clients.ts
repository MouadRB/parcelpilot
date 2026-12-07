import { ServiceClient, env } from '@ecom/common';

/**
 * Downstream services called synchronously by the Order Service.
 * Explicit timeouts (Phase 5 - Feature 3):
 *
 *   Customer Service      3s  simple database lookup
 *   Inventory Service     3s  simple database query
 *   Payment Service       5s  external payment gateway
 *   Shipping Service      5s  external API call
 *   Notification Service 10s  email/SMS sending
 *
 * Every client has retry (exponential backoff + jitter) and a circuit breaker
 * (50% failure threshold, 10 requests minimum, 30s reset). The Payment Service
 * breaker is the one required by Feature 1; the others protect the rest the same way.
 */
export interface Clients {
  customers: ServiceClient;
  inventory: ServiceClient;
  payments: ServiceClient;
  shipping: ServiceClient;
  notifications: ServiceClient;
}

export function createClients(): Clients {
  return {
    customers: new ServiceClient({
      service: 'customer-service',
      baseURL: env('CUSTOMER_SERVICE_URL', 'http://customer-service:3001'),
      timeoutMs: 3000,
    }),
    inventory: new ServiceClient({
      service: 'inventory-service',
      baseURL: env('INVENTORY_SERVICE_URL', 'http://inventory-service:3002'),
      timeoutMs: 3000,
    }),
    payments: new ServiceClient({
      service: 'payment-service',
      baseURL: env('PAYMENT_SERVICE_URL', 'http://payment-service:3004'),
      timeoutMs: 5000,
    }),
    shipping: new ServiceClient({
      service: 'shipping-service',
      baseURL: env('SHIPPING_SERVICE_URL', 'http://shipping-service:3005'),
      timeoutMs: 5000,
    }),
    notifications: new ServiceClient({
      service: 'notification-service',
      baseURL: env('NOTIFICATION_SERVICE_URL', 'http://notification-service:3006'),
      timeoutMs: 10_000,
    }),
  };
}

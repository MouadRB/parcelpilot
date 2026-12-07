import { AppError, envInt, logger } from '@ecom/common';

/**
 * Simulated external payment gateway.
 *
 * Chaos settings reproduce the Phase 5 test scenarios without code changes:
 *  - failureRate: probability (0..1) that a call fails with HTTP 503 (Test 2: retry)
 *  - delayMs: artificial latency before answering (Test 3: timeout)
 * They start from PAYMENT_FAILURE_RATE / PAYMENT_DELAY_MS and can be changed at
 * runtime by an admin through PUT /api/payments/chaos.
 */
export interface ChaosSettings {
  failureRate: number;
  delayMs: number;
}

export class ChaosController {
  private settings: ChaosSettings = {
    failureRate: Math.min(Math.max(envInt('PAYMENT_FAILURE_RATE', 0), 0), 1),
    delayMs: Math.max(envInt('PAYMENT_DELAY_MS', 0), 0),
  };

  get current(): ChaosSettings {
    return { ...this.settings };
  }

  update(settings: Partial<ChaosSettings>): ChaosSettings {
    this.settings = { ...this.settings, ...settings };
    logger.warn('chaos.updated', 'Payment gateway chaos settings changed', { ...this.settings });
    return this.current;
  }

  /** Applies the configured latency and random failures. */
  async apply(): Promise<void> {
    if (this.settings.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.settings.delayMs));
    }
    if (this.settings.failureRate > 0 && Math.random() < this.settings.failureRate) {
      logger.warn('payment.gateway.simulated_failure', 'Simulated payment gateway failure', { failureRate: this.settings.failureRate });
      throw new AppError(503, 'PAYMENT_GATEWAY_UNAVAILABLE', 'Payment gateway temporarily unavailable (simulated)');
    }
  }
}

export interface PaymentMethod {
  type: 'card' | 'paypal';
  token: string;
}

export type GatewayDecision = { approved: true } | { approved: false; reason: string };

const DECLINING_TOKENS: Record<string, string> = {
  tok_chargeDeclined: 'CARD_DECLINED',
  tok_insufficientFunds: 'INSUFFICIENT_FUNDS',
  tok_expiredCard: 'EXPIRED_CARD',
};

/** Card numbers never reach our services: clients send tokens (like Stripe test tokens). */
export function authorize(method: PaymentMethod, amount: number): GatewayDecision {
  const declined = DECLINING_TOKENS[method.token];
  if (declined) return { approved: false, reason: declined };
  if (amount > envInt('PAYMENT_MAX_AMOUNT', 20_000)) return { approved: false, reason: 'AMOUNT_LIMIT_EXCEEDED' };
  return { approved: true };
}

/**
 * Retry with exponential backoff and jitter (Phase 5 - Feature 2).
 *
 *   Attempt 1: immediate      -> FAIL
 *   Attempt 2: wait ~1s       -> FAIL
 *   Attempt 3: wait ~2s       -> FAIL
 *   Attempt 4: wait ~4s       -> SUCCESS / give up
 *
 * Jitter of +/-30% avoids a thundering herd when many clients retry together.
 */
export interface RetryPolicy {
  maxRetries: number;
  baseDelayMs: number;
  factor: number;
  jitter: number;
  maxDelayMs: number;
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxRetries: 3,
  baseDelayMs: 1000,
  factor: 2,
  jitter: 0.3,
  maxDelayMs: 10_000,
};

export interface RetryOptions extends RetryPolicy {
  shouldRetry: (error: unknown) => boolean;
  onRetry?: (error: unknown, retryNumber: number, delayMs: number) => void;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

/** Delay before retry number `retryNumber` (1-based): base * factor^(n-1) +/- jitter. */
export function computeBackoffDelay(retryNumber: number, policy: RetryPolicy, random: () => number = Math.random): number {
  const exponential = policy.baseDelayMs * policy.factor ** (retryNumber - 1);
  const jitterMultiplier = 1 + (random() * 2 - 1) * policy.jitter;
  return Math.max(0, Math.min(Math.round(exponential * jitterMultiplier), policy.maxDelayMs));
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function withRetry<T>(operation: (attempt: number) => Promise<T>, options: RetryOptions): Promise<T> {
  const sleep = options.sleep ?? defaultSleep;
  for (let attempt = 1; ; attempt++) {
    try {
      return await operation(attempt);
    } catch (error) {
      const retryNumber = attempt;
      if (retryNumber > options.maxRetries || !options.shouldRetry(error)) throw error;
      const delay = computeBackoffDelay(retryNumber, options, options.random);
      options.onRetry?.(error, retryNumber, delay);
      await sleep(delay);
    }
  }
}

import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_RETRY_POLICY, computeBackoffDelay, withRetry } from '../src/retry';

const noJitter = { ...DEFAULT_RETRY_POLICY, jitter: 0 };

describe('computeBackoffDelay', () => {
  it('doubles the delay for each retry: 1s, 2s, 4s', () => {
    expect(computeBackoffDelay(1, noJitter)).toBe(1000);
    expect(computeBackoffDelay(2, noJitter)).toBe(2000);
    expect(computeBackoffDelay(3, noJitter)).toBe(4000);
  });

  it('applies +/-30% jitter', () => {
    expect(computeBackoffDelay(1, DEFAULT_RETRY_POLICY, () => 0)).toBe(700);
    expect(computeBackoffDelay(1, DEFAULT_RETRY_POLICY, () => 1)).toBe(1300);
    for (let i = 0; i < 100; i++) {
      const delay = computeBackoffDelay(2, DEFAULT_RETRY_POLICY);
      expect(delay).toBeGreaterThanOrEqual(1400);
      expect(delay).toBeLessThanOrEqual(2600);
    }
  });

  it('caps the delay', () => {
    expect(computeBackoffDelay(10, noJitter)).toBe(DEFAULT_RETRY_POLICY.maxDelayMs);
  });
});

describe('withRetry', () => {
  const sleep = vi.fn(async () => undefined);

  it('retries at most 3 times (4 attempts) then rethrows', async () => {
    const operation = vi.fn(async () => {
      throw new Error('boom');
    });
    await expect(withRetry(operation, { ...noJitter, shouldRetry: () => true, sleep })).rejects.toThrow('boom');
    expect(operation).toHaveBeenCalledTimes(4);
  });

  it('succeeds on the 4th attempt after 1s, 2s and 4s waits', async () => {
    const waits: number[] = [];
    let calls = 0;
    const result = await withRetry(
      async () => {
        calls++;
        if (calls < 4) throw new Error('transient');
        return 'ok';
      },
      { ...noJitter, shouldRetry: () => true, sleep: async (ms) => void waits.push(ms) },
    );
    expect(result).toBe('ok');
    expect(waits).toEqual([1000, 2000, 4000]);
  });

  it('does not retry non-retryable errors', async () => {
    const operation = vi.fn(async () => {
      throw new Error('400 bad request');
    });
    await expect(withRetry(operation, { ...noJitter, shouldRetry: () => false, sleep })).rejects.toThrow();
    expect(operation).toHaveBeenCalledTimes(1);
  });

  it('reports each retry', async () => {
    const onRetry = vi.fn();
    await withRetry(
      async (attempt) => {
        if (attempt === 1) throw new Error('once');
        return attempt;
      },
      { ...noJitter, shouldRetry: () => true, onRetry, sleep },
    );
    expect(onRetry).toHaveBeenCalledWith(expect.any(Error), 1, 1000);
  });
});

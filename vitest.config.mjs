import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'services/*/test/**/*.test.ts'],
    environment: 'node',
    env: {
      SERVICE_NAME: 'test-service',
      JWT_SECRET: 'test-secret-that-is-at-least-32-characters-long',
      INTERNAL_API_KEY: 'test-internal-key',
      LOG_LEVEL: 'error',
      LOGSTASH_ENABLED: 'false'
    }
  }
});

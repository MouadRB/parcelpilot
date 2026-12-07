import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    // Tests load @ecom/common from source so the whole graph shares one copy of its
    // dependencies (otherwise zod's ESM and CJS builds yield two ZodError classes).
    alias: [{ find: /^@ecom\/common$/, replacement: fileURLToPath(new URL('./packages/common/src/index.ts', import.meta.url)) }],
  },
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

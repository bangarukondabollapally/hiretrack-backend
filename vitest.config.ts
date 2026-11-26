import { defineConfig } from 'vitest/config';

/**
 * Integration tests run against a dedicated, disposable MySQL database.
 * Defaults match the local test container described in README.md; override with
 * TEST_DB_* variables. tests/globalSetup.ts refuses any database not named *_test.
 */
const testDb = {
  DB_HOST: process.env.TEST_DB_HOST ?? '127.0.0.1',
  DB_PORT: process.env.TEST_DB_PORT ?? '3310',
  DB_NAME: process.env.TEST_DB_NAME ?? 'hiretrack_test',
  DB_USERNAME: process.env.TEST_DB_USERNAME ?? 'root',
  DB_PASSWORD: process.env.TEST_DB_PASSWORD ?? 'test_only_root',
  DB_SSL_MODE: 'DISABLED',
  DB_URL: '',
};

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    globalSetup: ['tests/globalSetup.ts'],
    fileParallelism: false, // files share one database
    testTimeout: 20_000,
    hookTimeout: 60_000,
    env: {
      ...testDb,
      NODE_ENV: 'test',
      JWT_SECRET: 'test-secret-key-for-hiretrack-tests-only-0123456789',
      JWT_EXPIRATION_MS: '3600000',
      FRONTEND_URL: '',
      ADMIN_EMAIL: 'placement.admin@test.local',
      ADMIN_PASSWORD: 'admin-test-password',
      GROQ_API_KEY: 'test-groq-key',
      GROQ_MODEL: 'test-model',
      GROQ_VISION_MODEL: '',
    },
  },
});

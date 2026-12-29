import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Тести не повинні залежати від таймзони машини/CI.
    env: { TZ: 'America/New_York' },
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          include: ['packages/**/*.test.ts', 'apps/bot/**/*.test.ts'],
          exclude: ['**/*.integration.test.ts', '**/node_modules/**'],
          environment: 'node',
        },
      },
      {
        extends: true,
        test: {
          // Проти одного локального Supabase: бот розбирає спільну чергу задач (claim_jobs),
          // тож паралельні файли крали б задачі один в одного — запускаємо послідовно.
          name: 'integration',
          include: ['packages/**/*.integration.test.ts', 'apps/bot/**/*.integration.test.ts'],
          environment: 'node',
          fileParallelism: false,
        },
      },
      {
        extends: true,
        test: {
          name: 'web',
          include: ['apps/web/**/*.test.{ts,tsx}'],
          environment: 'jsdom',
          setupFiles: ['apps/web/src/test/setup.ts'],
          testTimeout: 20_000,
        },
      },
    ],
  },
});

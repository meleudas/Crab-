import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['packages/**/*.test.ts', 'apps/**/*.test.ts'],
    // Тести не повинні залежати від таймзони машини/CI.
    env: { TZ: 'America/New_York' },
  },
});

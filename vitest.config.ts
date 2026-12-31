import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@': path.resolve('src') } },
  test: {
    environment: 'node',
    env: {
      // The speech models are large. Tests that need them ask for them.
      SPEECH_MODEL: 'off',
      // No test may reach the real API or use somebody's key by accident.
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
      ANTHROPIC_API_KEY: 'test',
      ANTHROPIC_AUTH_TOKEN: '',
    },
    testTimeout: 120_000,
    hookTimeout: 120_000,
    projects: [
      { extends: true, test: { name: 'unit', include: ['tests/unit/**/*.test.ts'] } },
      { extends: true, test: { name: 'integration', include: ['tests/integration/**/*.test.ts'], globalSetup: 'tests/integration/prepare.ts' } },
    ],
  },
});

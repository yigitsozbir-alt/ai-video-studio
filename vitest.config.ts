import path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { alias: { '@': path.resolve('src') } },
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts'],
    environment: 'node',
    // The speech models are large. Tests that need them ask for them.
    env: { SPEECH_MODEL: 'off' },
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});

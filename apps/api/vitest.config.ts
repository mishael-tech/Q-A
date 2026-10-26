import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    testTimeout: 30_000,
    hookTimeout: 60_000,
    include: ['test/**/*.test.ts'],
    // Node < 22.12 needs this flag for ESM-only deps used by Fastify's inject (no-op on newer Node).
    poolOptions: { forks: { execArgv: ['--experimental-require-module', '--no-warnings'] } },
  },
});

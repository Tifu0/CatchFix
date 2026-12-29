import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: [
            'packages/{contracts,domain,sdk-js}/tests/**/*.test.ts',
            'packages/adapters/tests/{claude,github}/**/*.test.ts',
            'apps/*/tests/**/*.test.ts',
            'tests/**/*.test.ts',
          ],
        },
      },
      {
        // Needs PostgreSQL. See TEST_DATABASE_URL in packages/adapters/tests/database.ts.
        test: { name: 'postgres', include: ['packages/adapters/tests/*.test.ts'] },
      },
    ],
  },
});

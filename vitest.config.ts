import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  test: {
    testTimeout: 10000,
    hookTimeout: 10000,
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/types/**', 'tests/**'],
      // Floors sit just under the current suite (35.7% statements, 24.3%
      // branches, 35.7% functions, 36.2% lines) so a new untested module or a
      // dropped test fails CI instead of silently lowering coverage.
      thresholds: {
        statements: 35,
        branches: 23.5,
        functions: 35,
        lines: 35.5,
      },
    },
  },
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
      '@config': path.resolve(import.meta.dirname, './src/config'),
      '@core': path.resolve(import.meta.dirname, './src/core'),
      '@commands': path.resolve(import.meta.dirname, './src/commands'),
      '@services': path.resolve(import.meta.dirname, './src/services'),
      '@utils': path.resolve(import.meta.dirname, './src/utils'),
      '@types': path.resolve(import.meta.dirname, './src/types'),
    },
  },
});

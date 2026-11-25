import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// SWC keeps decorator metadata, which NestJS dependency injection needs.
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    include: ['src/**/*.spec.ts', 'test/**/*.spec.ts'],
    // Database tests run with `pnpm test:int` (vitest.int.config.mts).
    exclude: ['**/*.int.spec.ts', '**/node_modules/**'],
    environment: 'node',
  },
});

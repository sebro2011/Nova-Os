import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    allowedHosts: ['.e2b.app'],
  },
  preview: {
    host: '0.0.0.0',
    allowedHosts: ['.e2b.app'],
  },
  build: {
    target: 'es2020',
    sourcemap: false,
    chunkSizeWarningLimit: 450,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/framer-motion')) return 'motion';
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    css: true,
    restoreMocks: true,
    // jsdom environment setup dominates the runtime; vmThreads reuses one
    // environment per worker instead of forking a process per file.
    pool: 'vmThreads',
    // GitHub-hosted runners are slower than dev machines; the default 5 s is
    // not enough for heavy desktop-render tests and produced repeated verify
    // flakes on tags. Assertions remain unchanged — only the budget grew.
    testTimeout: 10_000,
    hookTimeout: 10_000,
  },
});

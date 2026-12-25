import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// `base: './'` so the built site works from any static host or sub-folder.
export default defineConfig({
  base: './',
  plugins: [react()],
  worker: { format: 'es' },
  build: {
    // three.js (the 3D arm) is one library of about 560 kB, loaded on its own after the page is up
    chunkSizeWarningLimit: 600,
    rolldownOptions: {
      output: {
        // React and three.js in files of their own: they only change with an upgrade, so browsers keep them from one release to the next
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/ },
            { name: 'three', test: /node_modules[\\/]three[\\/]/ },
          ],
        },
      },
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    testTimeout: 60000,
  },
});

import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  server: {
    host: true,
    // The API runs as a separate process in development (npm run dev starts both).
    proxy: { '/api': 'http://localhost:8787' },
  },
  preview: { proxy: { '/api': 'http://localhost:8787' } },
  build: { chunkSizeWarningLimit: 1500 }, // Phaser alone is about 1.2 MB
});

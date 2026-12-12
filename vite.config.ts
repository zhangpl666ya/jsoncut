import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    watch: {
      ignored: ['**/demo/**', '**/exports/**', '**/*.mp4', '**/*.mp3'],
    },
    proxy: {
      '/api': {
        target: 'http://localhost:4173',
        changeOrigin: true,
      },
      '/ws': {
        target: 'ws://localhost:4173',
        ws: true,
      },
    },
  },
});

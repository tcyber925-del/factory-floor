import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': 'http://localhost:3001',
      '/webhooks': 'http://localhost:3001',
      '/mcp': 'http://localhost:3001',
      '/events': 'http://localhost:3001',
    },
  },
  build: { outDir: 'dist/web', emptyOutDir: true },
});

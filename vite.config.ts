import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // The runtime dependencies are pre-bundled up front. Without this, the
  // optimizer discovers them on the first request and tells the browser to
  // reload, which can land in the middle of an end-to-end test.
  optimizeDeps: {
    include: ['react', 'react-dom', 'react-dom/client', 'react-router-dom', '@tanstack/react-query'],
  },
  server: {
    port: 5173,
    strictPort: true,
    // The API binds to 127.0.0.1 only. `localhost` can resolve to `::1` on a
    // dual-stack host, which the API is not listening on, so the proxy targets
    // the loopback address explicitly.
    proxy: {
      '/api': 'http://127.0.0.1:3001',
      '/webhooks': 'http://127.0.0.1:3001',
      '/mcp': 'http://127.0.0.1:3001',
      '/events': 'http://127.0.0.1:3001',
    },
  },
  build: { outDir: 'dist/web', emptyOutDir: true },
});

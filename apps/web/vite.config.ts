import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.ZETTRA_API ?? 'http://127.0.0.1:4000',
        changeOrigin: true,
        // Dev only: the API refuses cross-origin writes, and the browser's Origin here is the Vite port.
        configure: (proxy) => proxy.on('proxyReq', (req) => req.removeHeader('origin')),
      },
    },
  },
});

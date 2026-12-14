import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    target: ['es2022', 'safari17'],
    rollupOptions: {
      output: {
        manualChunks: {
          // Keep the unchanged runtime cacheable across reader UI updates.
          react: ['react', 'react-dom/client'],
          pdfjs: ['pdfjs-dist/legacy/build/pdf.mjs'],
        },
      },
    },
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8421',
        changeOrigin: false,
      },
    },
  },
});

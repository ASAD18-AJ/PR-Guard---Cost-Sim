import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: { manualChunks: { react: ['react', 'react-dom', 'react/jsx-runtime'] } },
    },
  },
  server: {
    port: 3000,
    strictPort: true,
    proxy: {
      '/api': process.env.PR_GUARD_API_PROXY || 'http://localhost:8000',
      '/healthz': process.env.PR_GUARD_API_PROXY || 'http://localhost:8000',
    },
  },
})

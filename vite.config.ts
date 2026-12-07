import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// The dev server's own modules and websocket live under different origins than the app:// page,
// so the development policy has to name it; the release policy above stays strict.
const DEV_CSP = [
  "default-src 'self' http://localhost:5178 http://127.0.0.1:5178 http://[::1]:5178",
  "script-src 'self' 'unsafe-inline' 'unsafe-eval' http://localhost:5178 http://127.0.0.1:5178 http://[::1]:5178",
  "style-src 'self' 'unsafe-inline' http://localhost:5178 http://127.0.0.1:5178 http://[::1]:5178",
  'img-src * data: blob:',
  'media-src * blob: data:',
  'connect-src * data: blob:',
  'font-src * data:',
  "worker-src 'self' blob:",
].join('; ')

export default defineConfig({
  plugins: [react()],
  base: './',
  server: {
    port: 5178,
    strictPort: false,
    // The page itself still comes from app://leefy, so the dev modules it pulls in cross an
    // origin boundary; a policy that would refuse them cannot be tested against Vite.
    headers: { 'Content-Security-Policy': DEV_CSP },
    watch: {
      ignored: ['**/.*.tmpdir/**', '**/*.tmp', '**/node_modules/**', '**/dist/**'],
    },
  },
  build: {
    target: 'es2022',
    cssCodeSplit: false,
    reportCompressedSize: false,
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      output: {
        manualChunks: (id) => {
          if (id.includes('node_modules/react') || id.includes('node_modules/scheduler')) return 'react'
          if (id.includes('node_modules/hls.js')) return 'hls'
          return undefined
        },
      },
    },
  },
})

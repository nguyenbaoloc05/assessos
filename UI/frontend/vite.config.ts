import { defineConfig } from 'vite'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'

export default defineConfig({
  envDir: '../..',
  plugins: [react()],

  server: {
    fs: { allow: ['.', fileURLToPath(new URL('../../exam_folders', import.meta.url))] },
    port: 5173,
    strictPort: true,

    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8000',
        changeOrigin: true,
      },
    },
  },
})

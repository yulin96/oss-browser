import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'
import { resolve } from 'node:path'

export default defineConfig({
  define: {
    'import.meta.env.TAURI_ENV_PLATFORM': JSON.stringify(
      process.platform === 'win32' ? 'windows' : process.platform
    )
  },
  root: 'src/renderer',
  resolve: {
    alias: { '@': resolve('src/renderer/src'), '@renderer': resolve('src/renderer/src') }
  },
  server: { host: '127.0.0.1', port: 1420, strictPort: true },
  build: { outDir: '../../dist', emptyOutDir: true, target: ['chrome110', 'safari17'] },
  plugins: [vue(), tailwindcss()]
})

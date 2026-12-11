import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { appNotices } from '../scripts/app-notices'
import { fileURLToPath } from 'node:url'

export default defineConfig({
  plugins: [react(), appNotices()],
  resolve: { dedupe:['react','react-dom'], alias: {
    '@': fileURLToPath(new URL('../src', import.meta.url)),
    react: fileURLToPath(new URL('../node_modules/react', import.meta.url)),
    'react-dom': fileURLToPath(new URL('../node_modules/react-dom', import.meta.url)),
  } },
  define: { __APP_VERSION__: JSON.stringify(JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version) },
  build: { outDir: 'www', target: 'chrome100' },
})

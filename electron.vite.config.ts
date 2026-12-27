import { defineConfig } from 'electron-vite'
import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    build: {
      rollupOptions: {
        // query.js is the meeting-scribe-query command: the app's binary runs it with ELECTRON_RUN_AS_NODE=1
        input: { index: resolve('src/main/index.ts'), query: resolve('src/main/agentCli.ts') }
      }
    }
  },
  preload: {},
  renderer: {
    plugins: [react()]
  }
})

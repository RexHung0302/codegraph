import { defineConfig } from 'vite'

export default defineConfig({
  // the viewer fetches graph.json at module scope, which needs top-level await
  build: { target: 'es2022' },
})

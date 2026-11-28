import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const apiModule = new URL('./server/api.js', import.meta.url).href

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'travel-map-api',
      async configureServer(server) {
        const { mapApi } = await import(apiModule)
        server.middlewares.use(mapApi)
      },
      async configurePreviewServer(server) {
        const { mapApi } = await import(apiModule)
        server.middlewares.use(mapApi)
      },
    },
  ],
  server: { host: '127.0.0.1', port: 4178, strictPort: true },
})

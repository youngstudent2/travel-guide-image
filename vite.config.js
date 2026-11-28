import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { mapApi } from './server/api.js'

export default defineConfig({
  plugins: [
    react(),
    {
      name: 'travel-map-api',
      configureServer(server) {
        server.middlewares.use(mapApi)
      },
      configurePreviewServer(server) {
        server.middlewares.use(mapApi)
      },
    },
  ],
  server: { host: '127.0.0.1', port: 4178, strictPort: true },
})

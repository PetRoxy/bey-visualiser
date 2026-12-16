import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  // Served from https://<user>.github.io/bey-visualiser/ on GitHub Pages, so
  // assets and the index resolve under this sub-path. Vite rewrites bundled
  // asset URLs and index.html refs with this base; runtime fetch() URLs use
  // import.meta.env.BASE_URL (see src/components/Map.tsx).
  base: '/bey-visualiser/',
  plugins: [react()],
  optimizeDeps: {
    exclude: ['maplibre-gl', '@maplibre/maplibre-gl-leaflet'],
  },
})

# Context Checkpoint — 16 Dec 2026

## Objective
- Modernize bey-visualiser (React 19 / Vite / react-leaflet / MapLibre GL) from
  hackathon prototype to polished tool.
- **Status**: Tier 1–3 complete. Dark-mode basemap wired via OpenFreeMap/MapLibre.

## Key Decisions
- **Dark basemap**: OpenFreeMap dark via MapLibre GL (keyless, OSM-derived).
  CARTO and pure-CSS-filter approaches were rejected by the user.
- **Light basemap**: OSM raster `TileLayer` (unchanged).
- **Integration**: `@maplibre/maplibre-gl-leaflet` `maplibreGL()` Leaflet layer
  (extends `L.Layer`, defaults to `tilePane` z-200, below `overlayPane` z-400 so
  GeoJSON renders on top). Created imperatively via `useMap()`; added/removed on
  mount/unmount of `MaplibreBasemap`, which is rendered conditionally for dark
  mode so toggling cleanly swaps basemaps.
- **Packages added**: `maplibre-gl@6.22.0`, `@maplibre/maplibre-gl-leaflet@0.1.4`.
- **Vite**: `optimizeDeps.exclude: ['maplibre-gl', '@maplibre/maplibre-gl-leaflet']`.
  MapLibre GL v6 resolves its worker at runtime via
  `new URL('./maplibre-gl-worker.mjs', import.meta.url)`; pre-bundling pointed
  `import.meta.url` at `.vite/deps/`, whose sibling worker Vite served with an
  empty `Content-Type` and Firefox blocked → GL map never rendered. Excluding the
  dep loads it from `node_modules/.../dist/` (correct `.mjs` MIME). `npm run build`
  succeeds (large ~1.5 MB bundle expected for MapLibre GL).

## Work State
### Completed
- Tier 1–3 (1–3.4) implemented and verified.
- `MaplibreBasemap` component in `Map.tsx` (~line 150); conditional basemap at
  ~line 754: `theme === 'dark'` → `<MaplibreBasemap style="…/styles/dark" />`,
  else OSM `<TileLayer>`.
- `Map({ theme })` consumes `theme`; `App.tsx` `useTheme()` (localStorage key
  `bey-theme`, `prefers-color-scheme` default) sets `data-theme` on `<html>`.
- 3.2 responsive (`.panel--controls`/`.panel--corr` + `@media (max-width:640px)`)
  and 3.3 dark mode confirmed in code and noted in the tiers-2-3 checklist.

### Active
- None. All checks pass: `tsc -b --force` clean, `oxlint` clean (only the 3
  pre-existing `set-state-in-effect` warnings in `Map.tsx`), `prettier` clean,
  `npm run build` succeeds. Dark basemap renders correctly in the browser.

### Blocked
- None.

## Next Move
- Dark basemap confirmed rendering in the browser after the `optimizeDeps` fix.
  Commit Tier 1–3 changes when the user asks (do not commit unprompted).

## Relevant Files
- `src/components/Map.tsx` — `MaplibreBasemap` (~150), conditional basemap (~754),
  `Map({ theme })` (~162).
- `src/App.tsx` — `useTheme()`, toggle button, passes `theme` to `<Map>`.
- `src/index.css` — `[data-theme='dark']` tokens, responsive block (~235).
- `docs/modernization-tiers-2-3.md` — checklist; 3.2/3.3 marked done.
- `vite.config.ts` — react plugin, `base: '/bey-visualiser/'`,
  `optimizeDeps.exclude: ['maplibre-gl', '@maplibre/maplibre-gl-leaflet']`
  (required for the MapLibre GL dev worker to load with a correct MIME).
- `https://tiles.openfreemap.org/styles/dark` — OpenFreeMap dark style JSON.
- `https://tiles.openfreemap.org/styles/positron` — OpenFreeMap light style
  (optional alternative for light mode).

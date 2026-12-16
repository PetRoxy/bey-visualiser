# UI Modernization — Tiers 2 & 3 (deferred)

Companion to the Tier 1 pass (basemap, branding/header, card + form-control
styling, design tokens). Tier 1 should be done first; it establishes the CSS
variables / token layer these items consume.

All UI is inline-styled in `src/components/Map.tsx` (~1083 lines) plus the
`index.css` token layer added in Tier 1. Color logic lives in
`src/overlay.ts` (`RAMP`, `CATEGORICAL`) and `src/regression.ts`
(`METHOD_LABELS`, `statSymbol`, `readout`).

## Tier 2 — medium effort

### 2.1 Legend polish
`Legend` component in `Map.tsx` (~line 868).
- Replace 14×14 flat swatches with rounded swatches (`borderRadius: 4`) and a
  `1px` inner border using a token, not hardcoded `#999`.
- For sequential ramps (`RAMP` / `rampColor`), render a continuous **gradient
  bar** with min/max tick labels instead of discrete swatches when the active
  layer is sequential.
- Categorical legend (`CATEGORICAL`, `categoricalColor`) keeps discrete swatches
  but align label text on a baseline and use the neutral token scale for text.
- Tighten typography: use the token font-size scale (e.g. `--fs-sm`) instead of
  the hardcoded `12`.

### 2.2 Loading / error / empty states
Data is loaded with runtime `fetch()` from `public/data/`.
- **Loading**: show a spinner / skeleton overlay while `fetch()` is in flight;
  gate map layers on `status === 'ready'`.
- **Error**: friendly error panel (message + retry button) on `fetch` failure.
- **Empty**: when a loaded dataset has no features for the current view/zoom,
  show an inline "no data in view" hint in the legend/panel instead of a blank
  map.
- Track a single load status enum (`'idle' | 'loading' | 'ready' | 'error'`) per
  data source; surface it in the relevant panel.

### 2.3 Color palette cohesion
- Introduce a brand accent (reuse favicon purple `#863bff`) and a neutral
  scale as tokens (defined in Tier 1).
- Audit hardcoded colors: scatter points `#2b6cb0`, fit line `#e53e3e`,
  scatter background `#fafafa` in `CorrelationScatter` (~line 892); amber
  `warnStyle`, gray `hintStyle` — route through tokens.
- Keep `RAMP` / `CATEGORICAL` as the data-viz palettes; ensure UI chrome
  (panels, buttons, accents) uses the token palette so data colors stay
  distinct from chrome.

## Tier 3 — polish

### 3.1 index.html
- Set a proper `<title>` (drop bare `"bey-visualiser"`).
- Add `meta name="description"` and confirm `meta name="viewport"` is present.
- Add `theme-color` meta + favicon link (reuse `public/favicon.svg`).
- Add a font import (e.g. Inter) if desired; otherwise keep system-ui but
  document the decision.

### 3.2 Responsive layout
- `panelStyle` (top-right controls) and `corrPanelStyle` (top-left
  regression/scatter) are absolutely positioned; stack / reflow them on narrow
  widths (media query or container query).
- Make the scatter panel and legend collapse on small screens.

**Done.** `.panel--controls` / `.panel--corr` classes in `Map.tsx` with an
`@media (max-width: 640px)` block in `index.css` that stacks/repositions the two
panels on narrow widths.

### 3.3 Dark mode
- Add a light/dark toggle that swaps the token values (Tier 1 vars) via a
  `data-theme` attribute on `<html>` or a class.
- Provide dark values for: panel background, border, text, muted text, accent.
- Pick dark-friendly basemap variant (e.g. CARTO dark matter) and swap
  `CorrelationScatter` background / point / line colors per theme.
- Persist choice to `localStorage`.

**Done.** Toggle in `App.tsx` (`useTheme`, `localStorage` key `bey-theme`,
`prefers-color-scheme` default) sets `data-theme` on `<html>`; dark token block
in `index.css`. Basemap: light mode keeps the OSM raster `TileLayer`; dark mode
renders an OpenFreeMap dark vector style via MapLibre GL (`MaplibreBasemap` in
`Map.tsx`, `maplibre-gl` + `@maplibre/maplibre-gl-leaflet`). CARTO was rejected
by the user; OpenFreeMap dark is keyless and OSM-derived.

### 3.4 Micro-interactions
- Add `transition` on hover for buttons, selects, legend swatches.
- Subtle elevation change on panel focus/hover.
- Consider an icon library for the toggle/controls if scope allows (none today).

## Verification (run after each item)
```
npx tsc -b --force
npm run lint        # ignore 3 pre-existing set-state-in-effect warnings in Map.tsx
npx prettier --write src/components/Map.tsx
```

## Notes
- No CSS framework or icon library is installed; keep changes dependency-light
  unless a Tier 3 item explicitly justifies adding one.
- `resultsHtml` (`Map.tsx` ~line 727) builds tooltip HTML with winner/selected
  marks and a `<details>` "Show N more" toggle — keep its structure, only reskin
  colors/spacing via tokens.

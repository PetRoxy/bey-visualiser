# AGENTS.md

Rules for any agent working in this repo. Less capable agents will use this, so
keep it short and explicit.

## Act fast, don't over-think
- Make the edit, then verify. Do not deliberate at length or re-plan after each
  small step.
- If an edit or command fails, fix the immediate cause and retry. Do not step
  back and re-architect.
- Prefer a small working change over a "complete" refactor.
- Do not re-read files you just edited to reconfirm — trust the edit unless a
  check fails.
- When unsure, make a reasonable choice and proceed rather than pausing to ask.
  Only ask the user when a decision is genuinely ambiguous or destructive.

## Before claiming done, run the checks
```
npx tsc -b --force      # must exit 0
npm run lint            # oxlint; 3 pre-existing set-state-in-effect warnings in
                        # src/components/Map.tsx are acceptable, no new errors
npx prettier --write src/components/Map.tsx
```
Treat `tsc` errors as blocking. Ignore the 3 pre-existing `set-state-in-effect`
lint warnings in `Map.tsx`.

## Stack
- React 19 + TypeScript + Vite (`yarn`). Map: `react-leaflet` + `@turf/turf`.
- Dev server: `npm run dev` → http://localhost:5173/
- Data overlays are static JSON/GeoJSON served from `public/data/`. To add an
  election dataset, generate its `poll_index.json` + `poll_subdivisions.geojson`
  into `public/data/<id>/` and add an entry to `POLL_SOURCES` in
  `src/components/Map.tsx`.

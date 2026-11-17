# Map data

GeoJSON (and other) datasets served statically from `public/`. Files here are
copied verbatim into the build and available at the `/data/...` URL at runtime,
so load them with `fetch('/data/<file>')` rather than importing them — this
keeps large datasets out of the JS bundle.

All files are in WGS84 / EPSG:4326, which Leaflet expects.

| File                     | Source                    | Status                     |
| ------------------------ | ------------------------- | -------------------------- |
| `neighbourhoods.geojson` | City of Toronto Open Data | Loaded + displayed on map  |
| `city-wards.geojson`     | City of Toronto Open Data | Present, not yet displayed |

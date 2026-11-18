import { useEffect, useState } from 'react'
import { MapContainer, TileLayer, GeoJSON } from 'react-leaflet'
import type { FeatureCollection } from 'geojson'
import 'leaflet/dist/leaflet.css'

// Fix for default marker icons not loading under bundlers like Vite.
// Leaflet's default icon paths assume a static asset layout that Vite doesn't
// reproduce, so we point them at the CDN-hosted images instead.
import L from 'leaflet'
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png'
import markerIcon from 'leaflet/dist/images/marker-icon.png'
import markerShadow from 'leaflet/dist/images/marker-shadow.png'

L.Icon.Default.mergeOptions({
  iconRetinaUrl: markerIcon2x,
  iconUrl: markerIcon,
  shadowUrl: markerShadow,
})

// Selectable overlays. Each is fetched at runtime from public/data so the
// datasets stay out of the JS bundle.
type LayerKey = 'neighbourhoods' | 'wards' | 'census'

const LAYERS: Record<LayerKey, { label: string; url: string; color: string }> =
  {
    neighbourhoods: {
      label: 'Neighbourhoods',
      url: '/data/neighbourhoods.geojson',
      color: '#aa3bff',
    },
    wards: {
      label: 'Wards',
      url: '/data/city-wards.geojson',
      color: '#0ea5a4',
    },
    census: {
      label: 'Census tracts',
      url: '/data/census-tracts.geojson',
      color: '#f97316',
    },
  }

function Map() {
  // Default view: centroid of the Beaches-East York ward.
  const center: [number, number] = [43.6713, -79.3019]

  const [selected, setSelected] = useState<LayerKey>('neighbourhoods')
  const [data, setData] = useState<
    Partial<Record<LayerKey, FeatureCollection>>
  >({})

  // Fetch a layer's geojson the first time it's selected, then cache it.
  useEffect(() => {
    if (data[selected]) return
    fetch(LAYERS[selected].url)
      .then((res) => res.json())
      .then((geo: FeatureCollection) =>
        setData((prev) => ({ ...prev, [selected]: geo })),
      )
      .catch((err) =>
        console.error(`Failed to load ${LAYERS[selected].label}:`, err),
      )
  }, [selected, data])

  const geojson = data[selected]

  return (
    <div style={{ height: '100%', width: '100%', position: 'relative' }}>
      <label
        style={{
          position: 'absolute',
          top: 12,
          right: 12,
          zIndex: 1000,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '8px 12px',
          borderRadius: 6,
          background: '#fff',
          boxShadow: '0 1px 4px rgba(0, 0, 0, 0.3)',
          font: "14px system-ui, 'Segoe UI', Roboto, sans-serif",
        }}
      >
        Show:
        <select
          value={selected}
          onChange={(e) => setSelected(e.target.value as LayerKey)}
        >
          {(Object.keys(LAYERS) as LayerKey[]).map((key) => (
            <option key={key} value={key}>
              {LAYERS[key].label}
            </option>
          ))}
        </select>
      </label>

      <MapContainer
        center={center}
        zoom={12}
        scrollWheelZoom
        style={{ height: '100%', width: '100%' }}
      >
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        {geojson && (
          <GeoJSON
            key={selected}
            data={geojson}
            style={{
              color: LAYERS[selected].color,
              weight: 1,
              fillOpacity: 0.1,
            }}
            onEachFeature={(feature, layer) => {
              const name = feature.properties?.AREA_NAME
              if (name) layer.bindPopup(name)
            }}
          />
        )}
      </MapContainer>
    </div>
  )
}

export default Map

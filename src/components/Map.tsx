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

function Map() {
  // Default view: Toronto. Adjust to wherever you want to start.
  const center: [number, number] = [43.6532, -79.3832]

  // Neighbourhoods are fetched at runtime from public/data so the dataset
  // stays out of the JS bundle.
  const [neighbourhoods, setNeighbourhoods] =
    useState<FeatureCollection | null>(null)

  useEffect(() => {
    fetch('/data/neighbourhoods.geojson')
      .then((res) => res.json())
      .then((data: FeatureCollection) => setNeighbourhoods(data))
      .catch((err) => console.error('Failed to load neighbourhoods:', err))
  }, [])

  return (
    <MapContainer
      center={center}
      zoom={11}
      scrollWheelZoom
      style={{ height: '100%', width: '100%' }}
    >
      <TileLayer
        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
      />
      {neighbourhoods && (
        <GeoJSON
          data={neighbourhoods}
          style={{ color: '#aa3bff', weight: 1, fillOpacity: 0.1 }}
          onEachFeature={(feature, layer) => {
            const name = feature.properties?.AREA_NAME
            if (name) layer.bindPopup(name)
          }}
        />
      )}
    </MapContainer>
  )
}

export default Map

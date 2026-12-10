import { useEffect, useMemo, useState } from 'react'
import { MapContainer, TileLayer, GeoJSON } from 'react-leaflet'
import type { FeatureCollection, Feature } from 'geojson'
import 'leaflet/dist/leaflet.css'

// Fix for default marker icons not loading under bundlers like Vite.
// Leaflet's default icon paths assume a static asset layout that Vite doesn't
// reproduce, so we point them at the CDN-hosted images instead.
import L from 'leaflet'
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png'
import markerIcon from 'leaflet/dist/images/marker-icon.png'
import markerShadow from 'leaflet/dist/images/marker-shadow.png'

import type {
  IndexEntry,
  Dataset,
  CompositionDataset,
  DecileDataset,
} from '../overlay'
import {
  rampColor,
  quantileBreaks,
  classOf,
  categoryPercent,
  categoricalColor,
} from '../overlay'

L.Icon.Default.mergeOptions({
  iconRetinaUrl: markerIcon2x,
  iconUrl: markerIcon,
  shadowUrl: markerShadow,
})

// All data lives under public/data, served at <base>data/ — import.meta.env.BASE_URL
// is '/' in dev and '/bey-visualiser/' on GitHub Pages (always trailing-slashed),
// so these runtime fetch() URLs resolve correctly under either.
const DATA = `${import.meta.env.BASE_URL}data`

// Census tracts carry the breakdown data (joined on CTUID == dataset GeoUID),
// so the percentage choropleth is always drawn on this geometry.
const CENSUS_TRACTS_URL = `${DATA}/census-tracts.geojson`
// Voting sub-divisions carry the poll data (joined on AREA_LONG_CODE); the
// overlay is picked in two steps — a ward, then a candidate within that ward
// Poll overlays selectable from the "Election" picker. Each points at a
// poll_index.json + poll_subdivisions.geojson pair under /data/<id>/.
interface PollSource {
  id: string
  label: string
  index: string
  subdivisions: string
}

const POLL_SOURCES: PollSource[] = [
  {
    id: 'municipal-election-2026',
    label: 'Municipal 2026',
    index: `${DATA}/municipal-election-2026/poll_index.json`,
    subdivisions: `${DATA}/municipal-election-2026/poll_subdivisions.geojson`,
  },
  {
    id: 'by-election-2026',
    label: 'By-election 2026 — Beaches–East York',
    index: `${DATA}/byelection-2026/poll_index.json`,
    subdivisions: `${DATA}/byelection-2026/poll_subdivisions.geojson`,
  },
]

const CLASSES = 5 // quantile classes for the choropleths

// Per-ward candidate index, loaded from each election's poll_index.json.
interface PollIndex {
  wards: number[]
  wardCandidates: Record<string, string[]>
  // Optional friendly names; when present the ward picker shows the label
  // instead of "Ward N".
  wardLabels?: Record<string, string>
}

function Map() {
  // Default view: centroid of the Beaches-East York ward.
  const center: [number, number] = [43.6713, -79.3019]

  const [tracts, setTracts] = useState<FeatureCollection>()
  const [index, setIndex] = useState<IndexEntry[]>([])

  const [slug, setSlug] = useState('') // '' = no overlay
  const [categoryId, setCategoryId] = useState('')
  const [dataset, setDataset] = useState<Dataset>()
  const [pollSource, setPollSource] = useState<string>(POLL_SOURCES[0].id)

  // Poll overlay: per-sub-division councillor votes, joined on AREA_LONG_CODE.
  // Picked in two steps: a ward, then a candidate within it ('' = winners).
  const [pollData, setPollData] = useState<FeatureCollection>()
  const [pollIndex, setPollIndex] = useState<PollIndex>({
    wards: [],
    wardCandidates: {},
  })
  const [ward, setWard] = useState('') // '' = no poll overlay
  const [candidate, setCandidate] = useState('') // '' = colour by winner

  // Geometry + list of available overlays, loaded once.
  useEffect(() => {
    fetch(CENSUS_TRACTS_URL)
      .then((res) => res.json())
      .then(setTracts)
      .catch((err) => console.error('Failed to load census tracts:', err))
    fetch(`${DATA}/breakdowns/index.json`)
      .then((res) => res.json())
      .then(setIndex)
      .catch((err) => console.error('Failed to load overlay index:', err))
  }, [])

  // Poll overlay: candidate index + sub-division geometry, per selected election.
  // The whole election dataset is loaded once; the ward picker then narrows it.
  useEffect(() => {
    const source =
      POLL_SOURCES.find((s) => s.id === pollSource) ?? POLL_SOURCES[0]
    setWard('')
    setCandidate('')
    setPollData(undefined)
    fetch(source.index)
      .then((res) => res.json())
      .then((idx: PollIndex) => {
        setPollIndex({
          wards: idx.wards ?? [],
          wardCandidates: idx.wardCandidates ?? {},
          wardLabels: idx.wardLabels ?? {},
        })
        // An election with a single ward (e.g. a by-election) auto-selects it so
        // the overlay shows without a second click.
        if ((idx.wards ?? []).length === 1) setWard(String(idx.wards[0]))
      })
      .catch((err) => console.error('Failed to load poll index:', err))
    fetch(source.subdivisions)
      .then((res) => res.json())
      .then(setPollData)
      .catch((err) => console.error('Failed to load poll data:', err))
  }, [pollSource])

  // Load the selected dataset's values on demand.
  useEffect(() => {
    if (!slug) {
      setDataset(undefined)
      return
    }
    let cancelled = false
    fetch(`${DATA}/breakdowns/${slug}.json`)
      .then((res) => res.json())
      .then((ds: Dataset) => {
        if (cancelled) return
        setDataset(ds)
        // Default to the first leaf-ish category for composition datasets.
        if (ds.mode === 'composition') {
          setCategoryId(ds.categories[0]?.id ?? '')
        }
      })
      .catch((err) => console.error(`Failed to load ${slug}:`, err))
    return () => {
      cancelled = true
    }
  }, [slug])

  // Per-tract value (percentage or decile) and the colour classification.
  const painted = useMemo(() => {
    if (!dataset) return undefined
    return paint(dataset, dataset.mode === 'composition' ? categoryId : '')
  }, [dataset, categoryId])

  // Per-sub-division vote share within the chosen ward, coloured by quantile.
  // When no candidate is chosen, each sub-division is coloured by its poll
  // winner's share of the total.
  const wardPollData = useMemo(() => {
    if (!pollData || !ward) return undefined
    const features = pollData.features.filter(
      (f) => String(f.properties?.poll?.ward) === ward,
    )
    return features.length ? { ...pollData, features } : undefined
  }, [pollData, ward])

  const pollPainted = useMemo(
    () => paintPoll(wardPollData, candidate),
    [wardPollData, candidate],
  )

  // Candidates that ran in the chosen ward, for the candidate picker.
  const candidatesForWard = useMemo(
    () => (ward ? (pollIndex.wardCandidates[ward] ?? []) : []),
    [pollIndex, ward],
  )

  // A candidate is only valid within its own ward, so drop it when the ward
  // changes (or on initial load) and default to the winners view.
  useEffect(() => {
    if (!candidate || candidatesForWard.includes(candidate)) return
    setCandidate('')
  }, [candidate, candidatesForWard])

  const styleFeature = (feature?: Feature) => {
    const ctuid = feature?.properties?.CTUID as string | undefined
    const color = (ctuid && painted?.colors[ctuid]) || undefined
    return {
      color: '#555',
      weight: 0.5,
      fillColor: color ?? '#f0f0f0',
      fillOpacity: color ? 0.75 : 0.15,
    }
  }

  const stylePollFeature = (feature?: Feature) => {
    const code = feature?.properties?.AREA_LONG_CODE as string | undefined
    const color = (code && pollPainted?.colors[code]) || undefined
    return {
      color: '#444',
      weight: 0.5,
      fillColor: color ?? '#eaeaea',
      fillOpacity: color ? 0.8 : 0.1,
    }
  }

  return (
    <div style={{ height: '100%', width: '100%', position: 'relative' }}>
      <div style={panelStyle}>
        <label style={rowStyle}>
          Dataset:
          <select
            value={slug}
            onChange={(e) => {
              setSlug(e.target.value)
              setCategoryId('')
            }}
          >
            <option value="">None (boundaries only)</option>
            {index.map((entry) => (
              <option key={entry.slug} value={entry.slug}>
                {entry.name}
              </option>
            ))}
          </select>
        </label>

        {dataset?.mode === 'composition' && (
          <label style={rowStyle}>
            Category:
            <select
              value={categoryId}
              onChange={(e) => setCategoryId(e.target.value)}
            >
              {dataset.categories.map((cat) => (
                <option key={cat.id} value={cat.id}>
                  {' '.repeat((cat.depth - 1) * 2) + cat.label}
                </option>
              ))}
            </select>
          </label>
        )}

        {dataset?.mode === 'decile' && (
          <div style={{ fontSize: 12, color: '#555', maxWidth: 220 }}>
            {(dataset as DecileDataset).metric}, by decile (1 = lowest 10% of
            tracts).
          </div>
        )}

        <label style={rowStyle}>
          Election:
          <select
            value={pollSource}
            onChange={(e) => setPollSource(e.target.value)}
            style={{ flex: 1, minWidth: 0 }}
          >
            {POLL_SOURCES.map((source) => (
              <option key={source.id} value={source.id}>
                {source.label}
              </option>
            ))}
          </select>
        </label>

        <label style={rowStyle}>
          Ward:
          <select
            value={ward}
            onChange={(e) => {
              setWard(e.target.value)
              setCandidate('')
            }}
          >
            <option value="">None (no poll overlay)</option>
            {pollIndex.wards.map((w) => (
              <option key={w} value={String(w)}>
                {pollIndex.wardLabels?.[String(w)] ?? `Ward ${w}`}
              </option>
            ))}
          </select>
        </label>

        {ward && (
          <label style={rowStyle}>
            Candidate:
            <select
              value={candidate}
              onChange={(e) => setCandidate(e.target.value)}
            >
              <option value="">Winner (by vote share)</option>
              {candidatesForWard.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}

        {pollPainted && <Legend painted={pollPainted} />}
        {painted && <Legend painted={painted} />}
      </div>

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
        {tracts && (
          <GeoJSON
            key={`${slug}:${categoryId}`}
            data={tracts}
            style={styleFeature}
            onEachFeature={(feature, layer) => {
              const ctuid = feature.properties?.CTUID as string | undefined
              const name = feature.properties?.AREA_NAME ?? ctuid ?? 'Tract'
              const v = ctuid ? painted?.values[ctuid] : undefined
              const label =
                v == null
                  ? 'no data'
                  : dataset?.mode === 'decile'
                    ? `decile ${v}`
                    : `${v.toFixed(1)}%`
              layer.bindPopup(
                painted ? `<strong>${name}</strong><br/>${label}` : `${name}`,
              )
            }}
          />
        )}
        {wardPollData && (
          <GeoJSON
            key={`poll:${ward}:${candidate}`}
            data={wardPollData}
            style={stylePollFeature}
            onEachFeature={(feature, layer) => {
              layer.bindTooltip(resultsHtml(feature.properties, candidate))
            }}
          />
        )}
      </MapContainer>
    </div>
  )
}

// Colour + value tables for the current dataset/category selection.
interface Painted {
  colors: Record<string, string> // CTUID -> fill colour
  values: Record<string, number> // CTUID -> percentage or decile
  legend: { color: string; label: string }[]
}

function paint(dataset: Dataset, categoryId: string): Painted {
  const colors: Record<string, string> = {}
  const values: Record<string, number> = {}

  if (dataset.mode === 'decile') {
    const ds = dataset as DecileDataset
    for (const [geoUid, { decile }] of Object.entries(ds.values)) {
      values[geoUid] = decile
      colors[geoUid] = rampColor((decile - 1) / 9)
    }
    const legend = Array.from({ length: 10 }, (_, i) => ({
      color: rampColor(i / 9),
      label: `Decile ${i + 1}`,
    }))
    return { colors, values, legend }
  }

  const ds = dataset as CompositionDataset
  for (const geoUid of Object.keys(ds.values)) {
    const pct = categoryPercent(ds, geoUid, categoryId)
    if (pct != null) values[geoUid] = pct
  }
  const breaks = quantileBreaks(Object.values(values), CLASSES)
  for (const [geoUid, pct] of Object.entries(values)) {
    const cls = classOf(pct, breaks)
    colors[geoUid] = rampColor(cls / (CLASSES - 1))
  }
  const legend = legendFromBreaks(breaks)
  return { colors, values, legend }
}

// Full ranked poll results for a sub-division, as tooltip HTML. The poll
// winner is flagged with a star; when a candidate is selected they are also
// highlighted. Candidates are listed highest-vote first.
function resultsHtml(
  properties: Record<string, unknown> | undefined,
  candidate: string,
): string {
  const poll = properties?.poll as
    { total: number; votes: Record<string, number> } | undefined
  const areaName =
    (properties?.AREA_NAME as string | undefined) ?? 'Sub-division'
  if (!poll || !poll.total || !poll.votes) {
    return `<strong>${escapeHtml(areaName)}</strong><br/>No poll result`
  }
  const rows = Object.entries(poll.votes).sort((a, b) => b[1] - a[1])
  const winner = rows[0]?.[0] ?? ''
  const lines = rows.map(([cname, votes]) => {
    const pct = ((votes / poll.total) * 100).toFixed(1)
    const marks = []
    if (cname === winner) marks.push('★ winner')
    if (candidate && cname === candidate) marks.push('selected')
    const suffix = marks.length ? ` &nbsp;(${marks.join(' · ')})` : ''
    return `${escapeHtml(cname as string)}: ${votes} (${pct}%)${suffix}`
  })
  return `<strong>${escapeHtml(areaName)}</strong><br/>${lines.join('<br/>')}`
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

// Colour each voting sub-division. Two modes:
//  - Candidate mode (a candidate is chosen): intensity of that candidate's share
//    of the poll total, on a FIXED absolute 0–100% scale, so 10% always looks
//    the same no matter the poll.
//  - Winner mode (no candidate chosen): a distinct categorical colour per winning
//    candidate, so different winners read as different hues rather than shades.
// Sub-divisions with no poll are left uncoloured.
const POLL_PERCENT_STEPS = [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100]

function paintPoll(
  pollData: FeatureCollection | undefined,
  candidate: string,
): Painted {
  const colors: Record<string, string> = {}
  const values: Record<string, number> = {}

  if (!pollData) {
    return { colors, values, legend: [] }
  }

  // Winner mode: collect winning-candidate names (ordered by how often they win)
  // so each gets a stable, distinct categorical colour.
  const winnerCount: Record<string, number> = {}
  for (const feature of pollData.features) {
    const code = feature.properties?.AREA_LONG_CODE as string | undefined
    const poll = feature.properties?.poll as
      { total: number; votes: Record<string, number> } | undefined
    if (!code || !poll || !poll.total) continue

    if (candidate) {
      const votes = poll.votes?.[candidate]
      if (votes == null) continue // candidate did not run in this poll
      values[code] = (votes / poll.total) * 100
    } else {
      const top = Object.entries(poll.votes).sort((a, b) => b[1] - a[1])[0]
      if (!top) continue
      values[code] = (top[1] / poll.total) * 100
      winnerCount[top[0]] = (winnerCount[top[0]] ?? 0) + 1
    }
  }

  if (candidate) {
    // Fixed absolute intensity: share/100 straight onto the sequential ramp.
    for (const [code, share] of Object.entries(values)) {
      colors[code] = rampColor(share / 100)
    }
    return { colors, values, legend: legendFromPercent() }
  }

  // Winner mode: categorical colour per distinct winning candidate.
  const winners = Object.entries(winnerCount)
    .sort((a, b) => b[1] - a[1])
    .map(([name]) => name)
  for (const feature of pollData.features) {
    const code = feature.properties?.AREA_LONG_CODE as string | undefined
    const poll = feature.properties?.poll as
      { total: number; votes: Record<string, number> } | undefined
    if (!code || !poll || !poll.total) continue
    const top = Object.entries(poll.votes).sort((a, b) => b[1] - a[1])[0]
    if (!top) continue
    colors[code] = categoricalColor(top[0], winners)
  }
  return {
    colors,
    values,
    legend: winners.map((name) => ({
      color: categoricalColor(name, winners),
      label: `${name} (${winnerCount[name]} polls)`,
    })),
  }
}

function legendFromPercent(): Painted['legend'] {
  return POLL_PERCENT_STEPS.map((p) => ({
    color: rampColor(p / 100),
    label: `${p}%`,
  }))
}

// Legend for quantile-binned choropleths (used by the census-tract datasets).
function legendFromBreaks(breaks: number[]): Painted['legend'] {
  const edges = [0, ...breaks]
  return edges.map((lo, i) => {
    const hi = i < breaks.length ? breaks[i] : undefined
    const label =
      hi == null ? `≥ ${lo.toFixed(1)}%` : `${lo.toFixed(1)}–${hi.toFixed(1)}%`
    return { color: rampColor(i / (CLASSES - 1)), label }
  })
}

function Legend({ painted }: { painted: Painted }) {
  return (
    <div style={{ marginTop: 4, fontSize: 12 }}>
      {painted.legend.map((item, i) => (
        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span
            style={{
              width: 14,
              height: 14,
              background: item.color,
              border: '1px solid #999',
              display: 'inline-block',
            }}
          />
          {item.label}
        </div>
      ))}
    </div>
  )
}

const panelStyle: React.CSSProperties = {
  position: 'absolute',
  top: 12,
  right: 12,
  zIndex: 1000,
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  padding: '10px 12px',
  borderRadius: 6,
  background: '#fff',
  boxShadow: '0 1px 4px rgba(0, 0, 0, 0.3)',
  font: "14px system-ui, 'Segoe UI', Roboto, sans-serif",
  maxWidth: 260,
}

const rowStyle: React.CSSProperties = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  justifyContent: 'space-between',
  minWidth: 0,
}

export default Map

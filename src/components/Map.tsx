import { useEffect, useMemo, useState } from 'react'
import { MapContainer, TileLayer, GeoJSON, useMap } from 'react-leaflet'
import type { FeatureCollection, Feature } from 'geojson'
import 'leaflet/dist/leaflet.css'
import 'maplibre-gl/dist/maplibre-gl.css'
import { maplibreGL } from '@maplibre/maplibre-gl-leaflet'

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
  RAMP,
  quantileBreaks,
  classOf,
  categoryPercent,
  categoricalColor,
} from '../overlay'
import {
  regress,
  readout,
  scatterPoints,
  METHOD_LABELS,
  statSymbol,
} from '../regression'
import type {
  DimMeta,
  PollRecord,
  RegressionResult,
  RegressionMethod,
} from '../regression'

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
  // Poll-by-poll regression data (dimensions + candidate shares), used by the
  // "Correlation" panel. Municipal carries a per-ward table; the by-election
  // carries a single flat district table.
  analysis: string
}

const POLL_SOURCES: PollSource[] = [
  {
    id: 'municipal-election-2026',
    label: 'Municipal 2026',
    index: `${DATA}/municipal-election-2026/poll_index.json`,
    subdivisions: `${DATA}/municipal-election-2026/poll_subdivisions.geojson`,
    analysis: `${DATA}/municipal-election-2026/poll-analysis-municipal.json`,
  },
  {
    id: 'by-election-2026',
    label: 'By-election 2026 — Beaches–East York',
    index: `${DATA}/byelection-2026/poll_index.json`,
    subdivisions: `${DATA}/byelection-2026/poll_subdivisions.geojson`,
    analysis: `${DATA}/byelection-2026/poll-analysis-35007.json`,
  },
  {
    id: 'mayoral-election-2026',
    label: 'Mayoral 2026 — City-wide',
    index: `${DATA}/mayoral-election-2026/poll_index.json`,
    subdivisions: `${DATA}/mayoral-election-2026/poll_subdivisions.geojson`,
    analysis: `${DATA}/mayoral-election-2026/poll-analysis-mayoral.json`,
  },
]

const CLASSES = 5 // quantile classes for the choropleths

// Inline styles reference these CSS custom properties (defined in index.css) so
// panels, charts, and legend swatches share one design language instead of
// drifting hard-coded colours.
const tokens = {
  panelBg: 'var(--panel-bg)',
  panelBgSoft: 'var(--panel-bg-soft)',
  text: 'var(--text)',
  textSoft: 'var(--text-soft)',
  textMut: 'var(--text-mut)',
  border: 'var(--border)',
  borderStrong: 'var(--border-strong)',
  brand: 'var(--brand)',
  brand600: 'var(--brand-600)',
  success: 'var(--success)',
  warning: 'var(--warning)',
  trend: 'var(--trend)',
  radius: 'var(--radius)',
  radiusSm: 'var(--radius-sm)',
  shadow: 'var(--shadow)',
  fsSm: 'var(--fs-sm)',
} as const

// Per-ward candidate index, loaded from each election's poll_index.json.
interface PollIndex {
  wards: number[]
  wardCandidates: Record<string, string[]>
  // Optional friendly names; when present the ward picker shows the label
  // instead of "Ward N".
  wardLabels?: Record<string, string>
}

// Poll-by-poll regression table, fed by the "Correlation" panel. The by-election
// is a single flat district table (district-wide candidates); the municipal
// election carries one table per ward (per-ward candidates).
interface PollAnalysis {
  dimensions?: DimMeta[]
  pending_dimensions?: string[]
  // Flat district table (by-election): candidates are district-wide.
  candidates?: string[]
  polls?: PollRecord[]
  // Per-ward tables (municipal): candidates are per-ward.
  wards?: {
    ward: number
    name?: string
    candidates?: string[]
    polls?: PollRecord[]
  }[]
}

type LoadStatus = 'loading' | 'ok' | 'error'

function MaplibreBasemap({ style }: { style: string }) {
  const map = useMap()
  useEffect(() => {
    const layer = maplibreGL({ style, interactive: false })
    layer.addTo(map)
    return () => {
      map.removeLayer(layer)
    }
  }, [map, style])
  return null
}

function Map({ theme }: { theme: 'light' | 'dark' }) {
  // Default view: centroid of the Beaches-East York ward.
  const center: [number, number] = [43.6713, -79.3019]

  const [tracts, setTracts] = useState<FeatureCollection>()
  const [tractsState, setTractsState] = useState<LoadStatus>('loading')
  const [baseNonce, setBaseNonce] = useState(0) // bump to retry the base load
  const [index, setIndex] = useState<IndexEntry[]>([])

  const [slug, setSlug] = useState('') // '' = no overlay
  const [categoryId, setCategoryId] = useState('')
  const [dataset, setDataset] = useState<Dataset>()
  const [datasetState, setDatasetState] = useState<LoadStatus>('ok')
  const [datasetNonce, setDatasetNonce] = useState(0) // bump to retry the dataset load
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
  const [fillOpacity, setFillOpacity] = useState(0.75) // overlay colour strength
  const [pollState, setPollState] = useState<LoadStatus>('loading')
  const [pollNonce, setPollNonce] = useState(0) // bump to retry the poll load

  // Correlation panel: the poll-analysis table for the current election plus the
  // chosen census dimension. The ward and candidate come from the choropleth
  // pickers above, so "Winner" mode (candidate === '') disables the regression —
  // it needs a named candidate.
  const [analysis, setAnalysis] = useState<PollAnalysis>()
  const [regDimKey, setRegDimKey] = useState('')
  const [regMethod, setRegMethod] = useState<RegressionMethod>('ols')
  const [regWeighted, setRegWeighted] = useState(false)
  const [regOpen, setRegOpen] = useState(true)

  // Geometry + list of available overlays, loaded once (or on retry).
  useEffect(() => {
    setTractsState('loading')
    fetch(CENSUS_TRACTS_URL)
      .then((res) => res.json())
      .then((fc: FeatureCollection) => {
        setTracts(fc)
        setTractsState('ok')
      })
      .catch((err) => {
        console.error('Failed to load census tracts:', err)
        setTractsState('error')
      })
    fetch(`${DATA}/breakdowns/index.json`)
      .then((res) => res.json())
      .then(setIndex)
      .catch((err) => console.error('Failed to load overlay index:', err))
  }, [baseNonce])

  // Poll overlay: candidate index + sub-division geometry, per selected election.
  // The whole election dataset is loaded once; the ward picker then narrows it.
  useEffect(() => {
    const source =
      POLL_SOURCES.find((s) => s.id === pollSource) ?? POLL_SOURCES[0]
    setPollState('loading')
    fetch(source.analysis)
      .then((res) => res.json())
      .then(setAnalysis)
      .catch((err) => console.error('Failed to load poll analysis:', err))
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
      .then((fc: FeatureCollection) => {
        setPollData(fc)
        setPollState('ok')
      })
      .catch((err) => {
        console.error('Failed to load poll data:', err)
        setPollState('error')
      })
  }, [pollSource, pollNonce])

  // Load the selected dataset's values on demand.
  useEffect(() => {
    if (!slug) {
      setDataset(undefined)
      setDatasetState('ok')
      return
    }
    setDatasetState('loading')
    let cancelled = false
    fetch(`${DATA}/breakdowns/${slug}.json`)
      .then((res) => res.json())
      .then((ds: Dataset) => {
        if (cancelled) return
        setDataset(ds)
        setDatasetState('ok')
        // Default to the first leaf-ish category for composition datasets.
        if (ds.mode === 'composition') {
          setCategoryId(ds.categories[0]?.id ?? '')
        }
      })
      .catch((err) => {
        console.error(`Failed to load ${slug}:`, err)
        if (!cancelled) setDatasetState('error')
      })
    return () => {
      cancelled = true
    }
  }, [slug, datasetNonce])

  // "Show N more" in a poll tooltip is a native <details>, but the tooltip
  // follows the mouse so it's awkward to click. The E key toggles its open state
  // instead — it toggles every <details> currently in an open Leaflet tooltip.
  // Guarded so it doesn't fire while the user is typing in a control.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'e') return
      const target = document.activeElement
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLSelectElement ||
        target instanceof HTMLTextAreaElement
      ) {
        return
      }
      const details = document.querySelectorAll<HTMLElement>(
        '.leaflet-tooltip details',
      )
      if (details.length === 0) return
      details.forEach((el) => {
        const d = el as HTMLDetailsElement
        d.open = !d.open
      })
      // Prevent the browser default (e.g. quick-find) since we handled the key.
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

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

  // Candidates that ran in the chosen ward, for the candidate picker.
  const candidatesForWard = useMemo(
    () => (ward ? (pollIndex.wardCandidates[ward] ?? []) : []),
    [pollIndex, ward],
  )

  // The picker lists candidates by how well they finished: aggregate each
  // candidate's votes across the ward's sub-divisions and sort descending.
  // Falls back to the index order when the ward's poll data hasn't loaded.
  const orderedCandidates = useMemo(() => {
    if (!wardPollData) return candidatesForWard
    const totals: Record<string, number> = {}
    for (const f of wardPollData.features) {
      const poll = f.properties?.poll as
        { votes?: Record<string, number> } | undefined
      const votes = poll?.votes
      if (!votes) continue
      for (const [name, n] of Object.entries(votes)) {
        totals[name] = (totals[name] ?? 0) + n
      }
    }
    return [...candidatesForWard].sort(
      (a, b) => (totals[b] ?? 0) - (totals[a] ?? 0) || a.localeCompare(b),
    )
  }, [candidatesForWard, wardPollData])

  // A candidate is only valid within its own ward, so default to the winners
  // view when it isn't in the chosen ward.
  const activeCandidate = candidatesForWard.includes(candidate) ? candidate : ''

  const pollPainted = useMemo(
    () => paintPoll(wardPollData, activeCandidate),
    [wardPollData, activeCandidate],
  )

  // --- Correlation (ecological OLS) -----------------------------------------
  // Census dimensions shipped with the analysis table, and the "pending" ones
  // that arrive once the raw census breakdowns are loaded (shown but disabled).
  const dims = useMemo<DimMeta[]>(() => analysis?.dimensions ?? [], [analysis])
  const pendingDims = analysis?.pending_dimensions ?? []

  // Keep the dimension picker on a real key as tables load / change.
  const activeRegDimKey = dims.some((d) => d.key === regDimKey)
    ? regDimKey
    : (dims[0]?.key ?? '')

  // The table to regress over: the flat district table (by-election) or the
  // selected ward's table (municipal, where each ward is its own contest).
  const regTable = useMemo(() => {
    if (!analysis) return undefined
    if (analysis.wards)
      return analysis.wards.find((w) => String(w.ward) === ward)
    return analysis
  }, [analysis, ward])

  const selectedDim = dims.find((d) => d.key === activeRegDimKey)
  const reg = useMemo(() => {
    if (!regTable || !activeCandidate || !activeRegDimKey) return null
    return regress(
      regTable,
      activeRegDimKey,
      activeCandidate,
      regMethod,
      regWeighted,
    )
  }, [regTable, activeCandidate, activeRegDimKey, regMethod, regWeighted])

  const styleFeature = (feature?: Feature) => {
    const ctuid = feature?.properties?.CTUID as string | undefined
    const color = (ctuid && painted?.colors[ctuid]) || undefined
    return {
      color: tokens.textSoft,
      weight: 0.5,
      fillColor: color ?? tokens.panelBgSoft,
      fillOpacity: color ? fillOpacity : 0.15,
    }
  }

  const stylePollFeature = (feature?: Feature) => {
    const code = feature?.properties?.AREA_LONG_CODE as string | undefined
    const color = (code && pollPainted?.colors[code]) || undefined
    return {
      color: tokens.textSoft,
      weight: 0.5,
      fillColor: color ?? tokens.panelBgSoft,
      fillOpacity: color ? fillOpacity : 0.1,
    }
  }

  return (
    <div style={{ height: '100%', width: '100%', position: 'relative' }}>
      {analysis && (
        <div className="panel panel--corr" style={corrPanelStyle}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 8,
            }}
          >
            <strong>Correlation · census × candidate</strong>
            <button
              onClick={() => setRegOpen((o) => !o)}
              style={toggleStyle}
              aria-label={regOpen ? 'Collapse' : 'Expand'}
            >
              {regOpen ? '▾' : '▸'}
            </button>
          </div>

          {regOpen && (
            <>
              <label style={rowStyle}>
                Dimension:
                <select
                  value={activeRegDimKey}
                  onChange={(e) => setRegDimKey(e.target.value)}
                  style={{ flex: 1, minWidth: 0 }}
                >
                  {dims.map((d) => (
                    <option key={d.key} value={d.key}>
                      {d.label}
                      {d.quality === 'proxy' ? ' (proxy)' : ''}
                    </option>
                  ))}
                  {pendingDims.length > 0 && (
                    <optgroup label="Coming with census breakdowns">
                      {pendingDims.map((label) => (
                        <option key={label} value={label} disabled>
                          {label}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
              </label>

              <label style={rowStyle}>
                Fit:
                <select
                  value={regMethod}
                  onChange={(e) =>
                    setRegMethod(e.target.value as RegressionMethod)
                  }
                  style={{ flex: 1, minWidth: 0 }}
                >
                  {(
                    [
                      'ols',
                      'theil-sen',
                      'huber',
                      'spearman',
                      'quadratic',
                    ] as RegressionMethod[]
                  ).map((m) => (
                    <option key={m} value={m}>
                      {METHOD_LABELS[m]}
                    </option>
                  ))}
                </select>
              </label>

              <label style={rowStyle}>
                <input
                  type="checkbox"
                  checked={regWeighted}
                  onChange={(e) => setRegWeighted(e.target.checked)}
                />{' '}
                Weight by sample size
              </label>

              {selectedDim?.quality === 'proxy' && (
                <div style={warnStyle}>
                  {selectedDim.label} is a proxy dimension — the relationship is
                  approximate until the real census breakdown is loaded.
                </div>
              )}

              {!ward ? (
                <div style={hintStyle}>
                  Pick a ward and a candidate (above) to run a correlation.
                </div>
              ) : !activeCandidate ? (
                <div style={hintStyle}>
                  Pick a candidate (not “Winner”) to run a correlation.
                </div>
              ) : !reg ? (
                <div style={hintStyle}>
                  Not enough polls to regress {activeCandidate} in this contest.
                </div>
              ) : (
                <>
                  <CorrelationScatter
                    reg={reg}
                    xLabel={selectedDim?.label ?? activeRegDimKey}
                    yLabel={`${activeCandidate} share`}
                  />
                  <div style={{ fontSize: 12 }}>
                    <strong>
                      {statSymbol(reg.method)}={reg.r >= 0 ? '+' : ''}
                      {reg.r.toFixed(2)}
                    </strong>{' '}
                    · R²={reg.r2.toFixed(2)} · n={reg.n}
                  </div>
                  <div style={{ fontSize: 12, color: '#333' }}>
                    {readout(
                      reg,
                      selectedDim?.label ?? activeRegDimKey,
                      activeCandidate,
                    )}
                  </div>
                  {reg.noise && (
                    <div
                      style={{
                        display: 'inline-block',
                        fontSize: 11,
                        fontWeight: 600,
                        padding: '1px 6px',
                        borderRadius: 4,
                        marginTop: 4,
                        color: '#fff',
                        background: reg.noise.belowNoise
                          ? tokens.warning
                          : reg.noise.significant
                            ? tokens.success
                            : tokens.warning,
                      }}
                    >
                      {reg.noise.belowNoise
                        ? 'Below noise floor'
                        : reg.noise.significant
                          ? 'Significant effect'
                          : 'No detectable effect'}
                    </div>
                  )}
                </>
              )}

              <div style={{ fontSize: 11, color: '#888' }}>
                Poll-level (ecological) correlation, not individual behaviour.
              </div>
            </>
          )}
        </div>
      )}

      <div className="panel panel--controls" style={panelStyle}>
        <label style={rowStyle}>
          Dataset:
          <select
            value={slug}
            onChange={(e) => {
              setSlug(e.target.value)
              setCategoryId('')
              if (!e.target.value) setDataset(undefined)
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
          <div style={{ fontSize: 12, color: tokens.textSoft, maxWidth: 220 }}>
            {(dataset as DecileDataset).metric}, by decile (1 = lowest 10% of
            tracts).
          </div>
        )}

        {slug && datasetState === 'loading' && (
          <div style={{ fontSize: tokens.fsSm, color: tokens.textSoft }}>
            Loading dataset…
          </div>
        )}
        {slug && datasetState === 'error' && (
          <div
            style={{
              fontSize: tokens.fsSm,
              color: tokens.trend,
              display: 'flex',
              gap: 8,
              alignItems: 'center',
            }}
          >
            <span>Failed to load dataset.</span>
            <button
              className="btn"
              onClick={() => setDatasetNonce((n) => n + 1)}
            >
              Retry
            </button>
          </div>
        )}

        <label style={rowStyle}>
          Election:
          <select
            value={pollSource}
            onChange={(e) => {
              setPollSource(e.target.value)
              setWard('')
              setCandidate('')
              setPollData(undefined)
              setAnalysis(undefined)
            }}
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
              value={activeCandidate}
              onChange={(e) => setCandidate(e.target.value)}
            >
              <option value="">Winner (by vote share)</option>
              {orderedCandidates.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        )}

        {wardPollData && (
          <div style={hintStyle}>
            Poll tooltips list the top 5 candidates (+ your pick). Press{' '}
            <kbd style={kbdStyle}>E</kbd> to expand or collapse the rest.
          </div>
        )}

        {pollState === 'loading' && (
          <div style={{ fontSize: tokens.fsSm, color: tokens.textSoft }}>
            Loading election data…
          </div>
        )}
        {pollState === 'error' && (
          <div
            style={{
              fontSize: tokens.fsSm,
              color: tokens.trend,
              display: 'flex',
              gap: 8,
              alignItems: 'center',
            }}
          >
            <span>Failed to load election.</span>
            <button className="btn" onClick={() => setPollNonce((n) => n + 1)}>
              Retry
            </button>
          </div>
        )}

        <label style={rowStyle}>
          Colour opacity:
          <input
            type="range"
            min={0.1}
            max={1}
            step={0.05}
            value={fillOpacity}
            onChange={(e) => setFillOpacity(Number(e.target.value))}
            style={{ flex: 1, minWidth: 0 }}
          />
        </label>

        {pollPainted && <Legend painted={pollPainted} />}
        {painted && <Legend painted={painted} />}
      </div>

      <MapContainer
        center={center}
        zoom={12}
        scrollWheelZoom
        style={{ height: '100%', width: '100%' }}
      >
        {theme === 'dark' ? (
          <MaplibreBasemap style="https://tiles.openfreemap.org/styles/dark" />
        ) : (
          <TileLayer
            attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
            url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
          />
        )}
        {tracts && (
          <GeoJSON
            key={`${slug}:${categoryId}:${fillOpacity}`}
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
            key={`poll:${ward}:${activeCandidate}:${fillOpacity}`}
            data={wardPollData}
            style={stylePollFeature}
            onEachFeature={(feature, layer) => {
              layer.bindTooltip(
                resultsHtml(feature.properties, activeCandidate),
              )
            }}
          />
        )}
      </MapContainer>

      {tractsState === 'loading' && (
        <div className="map-state">
          <div className="spinner" aria-hidden="true" />
          Loading census tracts…
        </div>
      )}
      {tractsState === 'error' && (
        <div className="map-state">
          <strong>Couldn't load the map data</strong>
          <span>The census geometry failed to load.</span>
          <button className="btn" onClick={() => setBaseNonce((n) => n + 1)}>
            Retry
          </button>
        </div>
      )}
    </div>
  )
}

// Colour + value tables for the current dataset/category selection.
interface Painted {
  colors: Record<string, string> // CTUID -> fill colour
  values: Record<string, number> // CTUID -> percentage or decile
  legend: { color: string; label: string }[]
  gradient?: { minLabel: string; maxLabel: string }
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
    return {
      colors,
      values,
      legend,
      gradient: { minLabel: 'Decile 1', maxLabel: 'Decile 10' },
    }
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
  return {
    colors,
    values,
    legend,
    gradient: {
      minLabel: `0%`,
      maxLabel: `≥ ${(breaks[breaks.length - 1] ?? 0).toFixed(1)}%`,
    },
  }
}

// Ranked poll results for a sub-division, as tooltip HTML. The winner is flagged
// with a star; when a candidate is selected they are also highlighted. For
// fields with many candidates, only the top 5 plus the selected candidate are
// shown by default — the remainder are tucked into a collapsed <details> "Show N
// more" toggle so the tooltip stays compact but the full list is still
// reachable. Small fields (6 or fewer) show in full with no toggle.
const TOOLTIP_TOP = 5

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

  const lineFor = ([cname, votes]: [string, number]) => {
    const pct = ((votes / poll.total) * 100).toFixed(1)
    const marks = []
    if (cname === winner) marks.push('★ winner')
    if (candidate && cname === candidate) marks.push('selected')
    const suffix = marks.length ? ` &nbsp;(${marks.join(' · ')})` : ''
    return `${escapeHtml(cname)}: ${votes} (${pct}%)${suffix}`
  }

  const topNames = new Set(rows.slice(0, TOOLTIP_TOP).map((r) => r[0]))
  if (candidate && poll.votes[candidate] != null) topNames.add(candidate)

  const visible = rows.filter((r) => topNames.has(r[0]))
  const rest = rows.filter((r) => !topNames.has(r[0]))

  // A "Show N more" toggle only earns its space when it hides several candidates;
  // fold a short remainder into the main list so small fields (6 or fewer) show
  // in full with no toggle.
  if (rest.length <= 1) {
    return `<strong>${escapeHtml(areaName)}</strong><br/>${rows
      .map(lineFor)
      .join('<br/>')}`
  }

  let html = `<strong>${escapeHtml(areaName)}</strong><br/>${visible
    .map(lineFor)
    .join('<br/>')}`
  html += `<br/><details><summary>Show ${rest.length} more</summary>${rest
    .map(lineFor)
    .join('<br/>')}</details>`
  return html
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
    return {
      colors,
      values,
      legend: legendFromPercent(),
      gradient: { minLabel: '0%', maxLabel: '100%' },
    }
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
  if (painted.gradient) {
    return (
      <div style={{ marginTop: 4, fontSize: 12 }}>
        <div
          style={{
            height: 12,
            borderRadius: 3,
            border: `1px solid ${tokens.border}`,
            background: `linear-gradient(to right, ${RAMP.join(', ')})`,
          }}
        />
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            color: tokens.textSoft,
            marginTop: 3,
          }}
        >
          <span>{painted.gradient.minLabel}</span>
          <span>{painted.gradient.maxLabel}</span>
        </div>
      </div>
    )
  }
  return (
    <div style={{ marginTop: 4, fontSize: 12 }}>
      {painted.legend.map((item, i) => (
        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span
            className="swatch"
            style={{
              width: 14,
              height: 14,
              background: item.color,
              border: `1px solid ${tokens.border}`,
              borderRadius: 3,
              display: 'inline-block',
            }}
          />
          {item.label}
        </div>
      ))}
    </div>
  )
}

// Inline scatter of candidate share (Y) vs a census dimension (X) across polls,
// with the OLS fitted line. Geometry comes from scatterPoints(); this is just
// the SVG rendering — no charting dependency.
function CorrelationScatter({
  reg,
  xLabel,
  yLabel,
}: {
  reg: RegressionResult
  xLabel: string
  yLabel: string
}) {
  const lay = scatterPoints(reg, 240, 190)
  return (
    <svg
      width={lay.w}
      height={lay.h}
      style={{
        background: tokens.panelBgSoft,
        border: `1px solid ${tokens.border}`,
        borderRadius: 4,
      }}
    >
      {lay.yTicks.map((t, i) => (
        <g key={`y${i}`}>
          <line
            x1={lay.pad}
            y1={t.y}
            x2={lay.w - lay.pad}
            y2={t.y}
            stroke={tokens.border}
          />
          <text
            x={lay.pad - 4}
            y={t.y + 3}
            fontSize={8}
            textAnchor="end"
            fill={tokens.textMut}
          >
            {t.label}
          </text>
        </g>
      ))}
      {lay.xTicks.map((t, i) => (
        <text
          key={`x${i}`}
          x={t.x}
          y={lay.h - lay.pad + 10}
          fontSize={8}
          textAnchor="middle"
          fill={tokens.textMut}
        >
          {t.label}
        </text>
      ))}
      <line
        x1={lay.pad}
        y1={lay.h - lay.pad}
        x2={lay.w - lay.pad}
        y2={lay.h - lay.pad}
        stroke={tokens.borderStrong}
      />
      <line
        x1={lay.pad}
        y1={lay.pad}
        x2={lay.pad}
        y2={lay.h - lay.pad}
        stroke={tokens.borderStrong}
      />
      {lay.pts.map((p, i) => (
        <circle
          key={i}
          cx={p.cx}
          cy={p.cy}
          r={2}
          fill={tokens.brand}
          fillOpacity={0.5}
        />
      ))}
      {lay.curve ? (
        <polyline
          points={lay.curve.map((p) => `${p.x},${p.y}`).join(' ')}
          fill="none"
          stroke={tokens.trend}
          strokeWidth={1.5}
        />
      ) : (
        <line
          x1={lay.line.x1}
          y1={lay.line.y1}
          x2={lay.line.x2}
          y2={lay.line.y2}
          stroke={tokens.trend}
          strokeWidth={1.5}
        />
      )}
      <text
        x={lay.pad + (lay.w - lay.pad * 2) / 2}
        y={lay.h - 1}
        fontSize={9}
        textAnchor="middle"
        fill={tokens.textSoft}
      >
        {xLabel}
      </text>
      <text
        x={9}
        y={lay.h / 2}
        fontSize={9}
        textAnchor="middle"
        fill={tokens.textSoft}
        transform={`rotate(-90 9 ${lay.h / 2})`}
      >
        {yLabel}
      </text>
    </svg>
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
  borderRadius: tokens.radiusSm,
  background: tokens.panelBg,
  border: `1px solid ${tokens.border}`,
  boxShadow: tokens.shadow,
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

// Correlation panel lives in the top-left corner; left offset clears Leaflet's
// zoom control, which sits in that corner by default.
const corrPanelStyle: React.CSSProperties = {
  position: 'absolute',
  top: 12,
  left: 52,
  zIndex: 1000,
  display: 'flex',
  flexDirection: 'column',
  gap: 8,
  padding: '10px 12px',
  borderRadius: tokens.radiusSm,
  background: tokens.panelBg,
  border: `1px solid ${tokens.border}`,
  boxShadow: tokens.shadow,
  font: "14px system-ui, 'Segoe UI', Roboto, sans-serif",
  width: 260,
}

const toggleStyle: React.CSSProperties = {
  border: 'none',
  background: 'transparent',
  cursor: 'pointer',
  fontSize: 14,
  lineHeight: 1,
  padding: 0,
}

const hintStyle: React.CSSProperties = {
  fontSize: 12,
  color: tokens.textSoft,
  fontStyle: 'italic',
}

const kbdStyle: React.CSSProperties = {
  font: `11px system-ui, 'Segoe UI', Roboto, sans-serif`,
  fontStyle: 'normal',
  padding: '1px 4px',
  borderRadius: 3,
  border: `1px solid ${tokens.borderStrong}`,
  background: tokens.panelBgSoft,
  color: tokens.textSoft,
}

const warnStyle: React.CSSProperties = {
  fontSize: 12,
  color: tokens.brand600,
  background: tokens.panelBgSoft,
  border: `1px solid ${tokens.border}`,
  borderRadius: 4,
  padding: '4px 6px',
}

export default Map

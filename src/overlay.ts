// Data overlays: per-census-tract breakdowns served from
// public/data/breakdowns/. A "composition" dataset (e.g. ethnic origin) is
// coloured by the percentage a chosen category (e.g. Bengali) makes up of that
// dataset's total; a "decile" dataset (income statistics) is coloured by the
// income decile each tract falls into.

export interface IndexEntry {
  slug: string
  name: string
  mode: 'composition' | 'decile'
  categories?: number
}

export interface Category {
  id: string
  label: string
  depth: number
}

// values: GeoUID -> { _total, <vectorId>: count | null }
export interface CompositionDataset {
  name: string
  mode: 'composition'
  parent: string
  categories: Category[]
  values: Record<string, Record<string, number | null>>
}

// values: GeoUID -> { value, decile }
export interface DecileDataset {
  name: string
  mode: 'decile'
  metric: string
  values: Record<string, { value: number; decile: number }>
}

export type Dataset = CompositionDataset | DecileDataset

// ColorBrewer YlOrRd stops, interpolated for an arbitrary number of classes.
export const RAMP = ['#ffffb2', '#fecc5c', '#fd8d3c', '#f03b20', '#bd0026']

/** Colour for t in [0, 1] along the sequential ramp. */
export function rampColor(t: number): string {
  const clamped = Math.max(0, Math.min(1, t))
  const scaled = clamped * (RAMP.length - 1)
  const i = Math.floor(scaled)
  if (i >= RAMP.length - 1) return RAMP[RAMP.length - 1]
  const f = scaled - i
  return lerpHex(RAMP[i], RAMP[i + 1], f)
}

// ColorBrewer Set3 / Set1 / Dark2 — distinct qualitative colours for naming
// things (e.g. which candidate won a sub-division) where each value should read
// as its own hue rather than a step on an intensity ramp.
const CATEGORICAL = [
  '#8dd3c7',
  '#ffffb3',
  '#bebada',
  '#fb8072',
  '#80b1d3',
  '#fdb462',
  '#b3de69',
  '#fccde5',
  '#d9d9d9',
  '#bc80bd',
  '#ccebc5',
  '#ffed6f',
  '#4e79a7',
  '#f28e2b',
  '#e15759',
  '#76b7b2',
  '#59a14f',
  '#edc948',
  '#b07aa1',
  '#ff9da7',
]

/** Stable categorical colour for a name, given the ordered list of names. */
export function categoricalColor(name: string, names: string[]): string {
  const i = names.indexOf(name)
  if (i < 0) return CATEGORICAL[0]
  return CATEGORICAL[i % CATEGORICAL.length]
}

function lerpHex(a: string, b: string, f: number): string {
  const pa = parseHex(a)
  const pb = parseHex(b)
  const ch = (x: number, y: number) => Math.round(x + (y - x) * f)
  return rgbHex(ch(pa[0], pb[0]), ch(pa[1], pb[1]), ch(pa[2], pb[2]))
}

function parseHex(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

function rgbHex(r: number, g: number, b: number): string {
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')
}

/**
 * Quantile class breaks for a set of values. Returns the k-1 interior break
 * points, so a value's class is the count of breaks it exceeds (0..k-1).
 */
export function quantileBreaks(values: number[], classes: number): number[] {
  const sorted = [...values].sort((a, b) => a - b)
  const breaks: number[] = []
  for (let i = 1; i < classes; i++) {
    const pos = (sorted.length - 1) * (i / classes)
    const lo = Math.floor(pos)
    const hi = Math.ceil(pos)
    const v = sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
    breaks.push(v)
  }
  return breaks
}

/** Class index (0-based) for a value given interior break points. */
export function classOf(value: number, breaks: number[]): number {
  let i = 0
  while (i < breaks.length && value > breaks[i]) i++
  return i
}

/**
 * Percentage a category makes up of the dataset total for one tract, or null
 * when the tract has no data / a zero total.
 */
export function categoryPercent(
  ds: CompositionDataset,
  geoUid: string,
  categoryId: string,
): number | null {
  const row = ds.values[geoUid]
  if (!row) return null
  const total = row._total
  const count = row[categoryId]
  if (total == null || total === 0 || count == null) return null
  return (count / total) * 100
}

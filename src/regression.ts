export interface DimMeta {
  key: string
  label: string
  quality?: 'good' | 'proxy'
  note?: string
}

export interface PollRecord {
  shares: Record<string, number>
  dims: Record<string, number>
}

export interface RegressionResult {
  r: number
  r2: number
  slope: number
  intercept: number
  n: number
  points: [number, number][]
}

export function regress(
  table: { polls?: PollRecord[] },
  dimKey: string,
  candidate: string,
): RegressionResult | null {
  const points: [number, number][] = []
  for (const p of table.polls ?? []) {
    const x = p.dims?.[dimKey]
    const y = p.shares?.[candidate]
    if (Number.isFinite(x) && Number.isFinite(y)) {
      points.push([x, y])
    }
  }

  const n = points.length
  if (n < 3) return null

  const meanX = points.reduce((s, [x]) => s + x, 0) / n
  const meanY = points.reduce((s, [, y]) => s + y, 0) / n

  let sxx = 0
  let syy = 0
  let sxy = 0
  for (const [x, y] of points) {
    const dx = x - meanX
    const dy = y - meanY
    sxx += dx * dx
    syy += dy * dy
    sxy += dx * dy
  }

  if (sxx <= 0 || syy <= 0) return null

  const slope = sxy / sxx
  const intercept = meanY - slope * meanX
  const r = sxy / Math.sqrt(sxx * syy)

  return { r, r2: r * r, slope, intercept, n, points }
}

export function readout(
  reg: RegressionResult,
  dimLabel: string,
  candidate: string,
): string {
  const mag = Math.abs(reg.r)
  let strength: string
  if (mag >= 0.5) strength = 'strong'
  else if (mag >= 0.3) strength = 'moderate'
  else if (mag >= 0.1) strength = 'weak'
  else strength = 'negligible'

  let dir: string
  if (reg.slope > 0) dir = 'more support for'
  else if (reg.slope < 0) dir = 'less support for'
  else dir = 'no change in support for'

  const sign = reg.r > 0 ? '+' : ''
  const strengthHead = strength[0].toUpperCase() + strength.slice(1)
  return (
    `Across ${reg.n} polls, higher ${dimLabel} → ${dir} ${candidate} ` +
    `(r=${sign}${reg.r.toFixed(2)}, R²=${reg.r2.toFixed(2)}). ` +
    `${strengthHead} relationship.`
  )
}

export interface ScatterLayout {
  w: number
  h: number
  pad: number
  pts: { cx: number; cy: number }[]
  line: { x1: number; y1: number; x2: number; y2: number }
  xTicks: { x: number; label: string }[]
  yTicks: { y: number; label: string }[]
}

function fmt(v: number): string {
  if (Math.abs(v) >= 100) return v.toFixed(0)
  if (Math.abs(v) >= 10) return v.toFixed(1)
  return v.toFixed(2)
}

export function scatterPoints(
  reg: RegressionResult,
  w = 220,
  h = 180,
): ScatterLayout {
  const pad = 26
  const xs = reg.points.map((p) => p[0])
  const ys = reg.points.map((p) => p[1])

  let xMin = Math.min(...xs)
  let xMax = Math.max(...xs)
  let yMin = Math.min(0, ...ys)
  let yMax = Math.max(...ys)

  const lineX0 = xMin
  const lineX1 = xMax
  const lineY0 = reg.intercept + reg.slope * lineX0
  const lineY1 = reg.intercept + reg.slope * lineX1
  yMin = Math.min(yMin, lineY0, lineY1)
  yMax = Math.max(yMax, lineY0, lineY1)

  const xPad = (xMax - xMin) * 0.08 || 0.05
  const yPad = (yMax - yMin) * 0.08 || 0.05
  xMin -= xPad
  xMax += xPad
  yMin -= yPad
  yMax += yPad

  const plotW = w - pad * 2
  const plotH = h - pad * 2

  const sx = (x: number) => pad + ((x - xMin) / (xMax - xMin)) * plotW
  const sy = (y: number) => h - pad - ((y - yMin) / (yMax - yMin)) * plotH

  const pts = reg.points.map(([x, y]) => ({ cx: sx(x), cy: sy(y) }))
  const line = {
    x1: sx(lineX0),
    y1: sy(lineY0),
    x2: sx(lineX1),
    y2: sy(lineY1),
  }

  const tickValues = (min: number, max: number, count = 4) => {
    const out: number[] = []
    for (let i = 0; i <= count; i++) out.push(min + ((max - min) * i) / count)
    return out
  }

  const xTicks = tickValues(xMin, xMax).map((v) => ({ x: sx(v), label: fmt(v) }))
  const yTicks = tickValues(yMin, yMax).map((v) => ({ y: sy(v), label: fmt(v) }))

  return { w, h, pad, pts, line, xTicks, yTicks }
}

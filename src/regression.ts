export interface DimMeta {
  key: string
  label: string
  quality?: 'good' | 'proxy'
  note?: string
}

export interface PollRecord {
  shares: Record<string, number>
  dims: Record<string, number>
  total_votes?: number
}

export type RegressionMethod =
  'ols' | 'theil-sen' | 'huber' | 'spearman' | 'quadratic'

export interface NoiseBlock {
  medianN: number
  noiseFloor: number
  effectSize: number
  belowNoise: boolean
  ciLow: number
  ciHigh: number
  significant: boolean
}

export interface RegressionResult {
  method: RegressionMethod
  // Primary correlation statistic: Pearson r for ols/theil-sen/huber/quadratic,
  // Spearman rho for the 'spearman' method.
  r: number
  r2: number
  // For linear fits: y = intercept + slope*x.
  // For quadratic: y = intercept + slope*x + q*x^2 (curvature lives in `q`).
  slope: number
  intercept: number
  q?: number
  n: number
  points: [number, number, number][]
  noise?: NoiseBlock
  weighted?: boolean
}

function collectPoints(
  table: { polls?: PollRecord[] },
  dimKey: string,
  candidate: string,
): { points: [number, number, number][]; ns: number[] } {
  const points: [number, number, number][] = []
  const ns: number[] = []
  for (const p of table.polls ?? []) {
    const x = p.dims?.[dimKey]
    const y = p.shares?.[candidate]
    if (Number.isFinite(x) && Number.isFinite(y)) {
      const votes = p.total_votes
      const w = votes && votes > 0 ? votes : 1
      points.push([x, y, w])
      // Keep ns index-aligned with points; NaN when sample size is unknown.
      ns.push(votes && votes > 0 ? votes : NaN)
    }
  }
  return { points, ns }
}

function median(values: number[]): number {
  if (values.length === 0) return 0
  const s = [...values].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

// Weighted median: sort by value, accumulate weight, take the value where the
// cumulative weight first reaches half the total.
function weightedMedian(pairs: [number, number][]): number {
  if (pairs.length === 0) return 0
  const s = [...pairs].sort((a, b) => a[0] - b[0])
  const total = s.reduce((acc, [, w]) => acc + w, 0)
  let cum = 0
  for (const [v, w] of s) {
    cum += w
    if (cum * 2 >= total) return v
  }
  return s[s.length - 1][0]
}

// Pearson correlation between two equal-length series.
function pearson(xs: number[], ys: number[]): number {
  const n = xs.length
  const mx = xs.reduce((s, x) => s + x, 0) / n
  const my = ys.reduce((s, y) => s + y, 0) / n
  let sxx = 0
  let syy = 0
  let sxy = 0
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx
    const dy = ys[i] - my
    sxx += dx * dx
    syy += dy * dy
    sxy += dx * dy
  }
  if (sxx <= 0 || syy <= 0) return 0
  return sxy / Math.sqrt(sxx * syy)
}

// Weighted Pearson correlation. Weights are positive sample sizes.
function weightedPearson(xs: number[], ys: number[], ws: number[]): number {
  const n = xs.length
  const wsum = ws.reduce((s, w) => s + w, 0)
  const mx = xs.reduce((s, x, i) => s + x * ws[i], 0) / wsum
  const my = ys.reduce((s, y, i) => s + y * ws[i], 0) / wsum
  let sxx = 0
  let syy = 0
  let sxy = 0
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx
    const dy = ys[i] - my
    sxx += ws[i] * dx * dx
    syy += ws[i] * dy * dy
    sxy += ws[i] * dx * dy
  }
  if (sxx <= 0 || syy <= 0) return 0
  return sxy / Math.sqrt(sxx * syy)
}

// Replace ties with their average rank (standard for Spearman).
function ranks(values: number[]): number[] {
  const order = values
    .map((v, i) => [v, i] as [number, number])
    .sort((a, b) => a[0] - b[0])
  const out = new Array<number>(values.length)
  let i = 0
  while (i < order.length) {
    let j = i
    while (j < order.length && order[j][0] === order[i][0]) j++
    const avg = (i + j - 1) / 2 + 1
    for (let k = i; k < j; k++) out[order[k][1]] = avg
    i = j
  }
  return out
}

// OLS on (x, y, w), returning slope + intercept in original units plus the
// standard error of the slope (for a 95% CI). `weighted` uses sample-size
// weights; when false every point carries weight 1.
function olsFit(
  points: [number, number, number][],
  weighted: boolean,
): {
  slope: number
  intercept: number
  seSlope: number
} {
  const n = points.length
  const w = (i: number) => (weighted ? points[i][2] : 1)
  const wsum = points.reduce((s, _, i) => s + w(i), 0)
  const meanX = points.reduce((s, [x], i) => s + x * w(i), 0) / wsum
  const meanY = points.reduce((s, [, y], i) => s + y * w(i), 0) / wsum
  let sxx = 0
  let sxy = 0
  for (let i = 0; i < n; i++) {
    const dx = points[i][0] - meanX
    sxx += w(i) * dx * dx
    sxy += w(i) * dx * (points[i][1] - meanY)
  }
  const slope = sxx <= 0 ? 0 : sxy / sxx
  const intercept = meanY - slope * meanX
  // Residual variance weighted, df = n - 2 for a simple linear fit.
  let ssRes = 0
  for (let i = 0; i < n; i++) {
    const r = points[i][1] - (intercept + slope * points[i][0])
    ssRes += w(i) * r * r
  }
  const df = Math.max(1, n - 2)
  const s2 = ssRes / df
  const seSlope = sxx <= 0 ? 0 : Math.sqrt(s2 / sxx)
  return { slope, intercept, seSlope }
}

// Theil–Sen: weighted median of all pairwise slopes, robust to outliers.
// When weighted, each pair contributes weight w_i * w_j.
function theilSen(
  points: [number, number, number][],
  weighted: boolean,
): {
  slope: number
  intercept: number
} {
  const pairs: [number, number][] = []
  const n = points.length
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const dx = points[i][0] - points[j][0]
      if (dx !== 0) {
        const s = (points[i][1] - points[j][1]) / dx
        const w = weighted ? points[i][2] * points[j][2] : 1
        pairs.push([s, w])
      }
    }
  }
  const slope = weightedMedian(pairs)
  const interceptPairs: [number, number][] = points.map(([x, y, w]) => [
    y - slope * x,
    weighted ? w : 1,
  ])
  const intercept = weightedMedian(interceptPairs)
  return { slope, intercept }
}

// Huber IRLS: weighted least squares down-weighting large residuals.
// `weighted` multiplies each point's sample-size weight by its robustness
// weight; when false every point carries sample weight 1.
function huberFit(
  points: [number, number, number][],
  weighted: boolean,
): {
  slope: number
  intercept: number
} {
  const n = points.length
  const xs = points.map((p) => p[0])
  const ys = points.map((p) => p[1])
  const sw = points.map((p) => (weighted ? p[2] : 1))
  const swsum = sw.reduce((s, w) => s + w, 0)
  const mx = xs.reduce((s, x, i) => s + x * sw[i], 0) / swsum
  const my = ys.reduce((s, y, i) => s + y * sw[i], 0) / swsum
  const zx = xs.map((x) => x - mx)
  const zy = ys.map((y) => y - my)

  const c = 1.5
  let slope = 0
  let weights = new Array(n).fill(1)

  for (let iter = 0; iter < 25; iter++) {
    // Weighted least squares for the centered model (sample × robustness).
    let sxx = 0
    let sxy = 0
    for (let i = 0; i < n; i++) {
      const w = sw[i] * weights[i]
      sxx += w * zx[i] * zx[i]
      sxy += w * zx[i] * zy[i]
    }
    if (sxx <= 0) break
    const newSlope = sxy / sxx
    const newIntercept = 0
    const residuals = zy.map((y, i) => y - (newIntercept + newSlope * zx[i]))
    const mad = median(residuals.map((r) => Math.abs(r)))
    const sigma = mad / 0.6745 || 1
    const newWeights = residuals.map((r) => {
      const u = Math.abs(r) / (c * sigma)
      return u <= 1 ? 1 : 1 / u
    })
    if (Math.abs(newSlope - slope) < 1e-9) {
      slope = newSlope
      break
    }
    slope = newSlope
    weights = newWeights
  }
  return { slope, intercept: my - slope * mx }
}

// y = a + b x + c x^2 via the normal equations (3×3 solve), optionally
// weighted by sample size.
function quadraticFit(points: [number, number, number][], weighted: boolean) {
  let s0 = 0
  let s1 = 0
  let s2 = 0
  let s3 = 0
  let s4 = 0
  let sy0 = 0
  let sy1 = 0
  let sy2 = 0
  for (const [x, y, w] of points) {
    const q = weighted ? w : 1
    s0 += q
    s1 += q * x
    s2 += q * x * x
    s3 += q * x * x * x
    s4 += q * x * x * x * x
    sy0 += q * y
    sy1 += q * x * y
    sy2 += q * x * x * y
  }
  // [s0 s1 s2; s1 s2 s3; s2 s3 s4] [a b c]^T = [sy0 sy1 sy2]^T
  const m = [
    [s0, s1, s2, sy0],
    [s1, s2, s3, sy1],
    [s2, s3, s4, sy2],
  ]
  const [a, b, c] = solve3(m)
  return { a, b, c }
}

function solve3(m: number[][]): [number, number, number] {
  // Gaussian elimination with partial pivoting on a 3×3 augmented matrix.
  for (let col = 0; col < 3; col++) {
    let pivot = col
    for (let r = col + 1; r < 3; r++) {
      if (Math.abs(m[r][col]) > Math.abs(m[pivot][col])) pivot = r
    }
    ;[m[col], m[pivot]] = [m[pivot], m[col]]
    const d = m[col][col]
    if (Math.abs(d) < 1e-12) continue
    for (let r = 0; r < 3; r++) {
      if (r === col) continue
      const factor = m[r][col] / d
      for (let k = col; k < 4; k++) m[r][k] -= factor * m[col][k]
    }
  }
  return [
    m[0][3] / (m[0][0] || 1e-12),
    m[1][3] / (m[1][1] || 1e-12),
    m[2][3] / (m[2][2] || 1e-12),
  ]
}

// Noise floor from per-poll sample sizes: the median sample size sets a noise
// floor (±0.5·1/sqrt(n), 1 SD on a 0–1 share). The effect size is the slope
// over the data's x-range (change in share across the full dimension). A 95% CI
// on the slope (from OLS se) flags significance; "below noise" when the effect
// is smaller than the noise floor.
function computeNoise(
  points: [number, number, number][],
  ns: number[],
  slope: number,
  seSlope: number,
): NoiseBlock | undefined {
  const known = ns.filter((v) => Number.isFinite(v) && v > 0)
  if (known.length === 0) return undefined
  const medianN = median(known)
  const noiseFloor = 0.5 / Math.sqrt(medianN)
  const xs = points.map((p) => p[0])
  const rangeX = Math.max(...xs) - Math.min(...xs)
  const effectSize = Math.abs(slope) * rangeX
  const z = 1.96
  return {
    medianN,
    noiseFloor,
    effectSize,
    belowNoise: effectSize < noiseFloor,
    ciLow: slope - z * seSlope,
    ciHigh: slope + z * seSlope,
    significant: slope - z * seSlope > 0 || slope + z * seSlope < 0,
  }
}

export function regress(
  table: { polls?: PollRecord[] },
  dimKey: string,
  candidate: string,
  method: RegressionMethod = 'ols',
  weighted: boolean = false,
): RegressionResult | null {
  const { points, ns } = collectPoints(table, dimKey, candidate)
  const n = points.length
  if (n < 3) return null

  const xs = points.map((p) => p[0])
  const ys = points.map((p) => p[1])
  const ws = points.map((p) => p[2])
  // Noise/significance baseline always uses an OLS fit so the CI and effect
  // size are internally consistent across methods.
  const ols = olsFit(points, weighted)
  const noise = computeNoise(points, ns, ols.slope, ols.seSlope)
  const withNoise = { noise, weighted }

  if (method === 'quadratic') {
    if (n < 4) return null
    const { a, b, c } = quadraticFit(points, weighted)
    const meanY = ys.reduce((s, y) => s + y, 0) / n
    let ssRes = 0
    let ssTot = 0
    for (let i = 0; i < n; i++) {
      const yhat = a + b * xs[i] + c * xs[i] * xs[i]
      ssRes += (ys[i] - yhat) ** 2
      ssTot += (ys[i] - meanY) ** 2
    }
    const r2 = ssTot > 0 ? Math.max(0, 1 - ssRes / ssTot) : 0
    return {
      method,
      r: Math.sqrt(r2),
      r2,
      slope: b,
      intercept: a,
      q: c,
      n,
      points,
      ...withNoise,
    }
  }

  if (method === 'spearman') {
    const rx = ranks(xs)
    const ry = ranks(ys)
    const rho = weighted ? weightedPearson(xs, ys, ws) : pearson(rx, ry)
    return {
      method,
      r: rho,
      r2: rho * rho,
      slope: ols.slope,
      intercept: ols.intercept,
      n,
      points,
      ...withNoise,
    }
  }

  // Linear-style fits: ols / theil-sen / huber. All report the Pearson r of the
  // cloud plus their own slope/intercept.
  const r = weighted ? weightedPearson(xs, ys, ws) : pearson(xs, ys)
  let slope: number
  let intercept: number
  if (method === 'theil-sen') {
    ;({ slope, intercept } = theilSen(points, weighted))
  } else if (method === 'huber') {
    ;({ slope, intercept } = huberFit(points, weighted))
  } else {
    slope = ols.slope
    intercept = ols.intercept
  }

  return {
    method,
    r,
    r2: r * r,
    slope,
    intercept,
    n,
    points,
    ...withNoise,
  }
}

export const METHOD_LABELS: Record<RegressionMethod, string> = {
  ols: 'OLS (linear)',
  'theil-sen': 'Theil–Sen (robust)',
  huber: 'Huber (robust)',
  spearman: 'Spearman (rank)',
  quadratic: 'Quadratic (curve)',
}

// The headline statistic's label depends on the method (rho vs r).
export function statSymbol(method: RegressionMethod): string {
  return method === 'spearman' ? 'ρ' : 'r'
}

export function readout(
  reg: RegressionResult,
  dimLabel: string,
  candidate: string,
): string {
  if (reg.method === 'quadratic') {
    const curv = reg.q ?? 0
    const shape =
      curv > 0
        ? 'curving up (support rises faster at high values)'
        : curv < 0
          ? 'curving down (support tapers at high values)'
          : 'roughly linear'
    const mag = Math.abs(reg.r)
    const fit =
      mag >= 0.5
        ? 'strong'
        : mag >= 0.3
          ? 'moderate'
          : mag >= 0.1
            ? 'weak'
            : 'weak'
    return (
      `Across ${reg.n} polls, ${dimLabel} vs ${candidate} is best fit by a curve ` +
      `that ${shape} (R²=${reg.r2.toFixed(2)}, ${fit} fit).` +
      noiseSentence(reg.noise)
    )
  }

  const symbol = statSymbol(reg.method)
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
    `(${symbol}=${sign}${reg.r.toFixed(2)}, R²=${reg.r2.toFixed(2)}). ` +
    `${strengthHead} relationship.` +
    noiseSentence(reg.noise)
  )
}

// A plain-language noise/significance readout appended to the headline.
function noiseSentence(noise: NoiseBlock | undefined): string {
  if (!noise) return ''
  const pct = (v: number) => `${(v * 100).toFixed(1)}%`
  const sig = noise.significant
    ? 'statistically significant'
    : 'not significant'
  const effect = pct(noise.effectSize)
  const floor = pct(noise.noiseFloor)
  const verdict = noise.belowNoise
    ? `effect (${effect}) below the ${floor} noise floor — likely not robust.`
    : `effect (${effect}) above the ${floor} noise floor — robust.`
  return ` ${sig}; ${verdict}`
}

export interface ScatterLayout {
  w: number
  h: number
  pad: number
  pts: { cx: number; cy: number }[]
  line: { x1: number; y1: number; x2: number; y2: number }
  curve?: { x: number; y: number }[]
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

  // Fitted curve / line. For linear methods it's a straight line; for the
  // quadratic method it's a sampled parabola.
  const isQuad = reg.method === 'quadratic'
  let curve: { x: number; y: number }[] | undefined
  let line = { x1: 0, y1: 0, x2: 0, y2: 0 }

  if (isQuad) {
    const steps = 40
    curve = []
    for (let i = 0; i <= steps; i++) {
      const x = xMin + ((xMax - xMin) * i) / steps
      curve.push({ x, y: reg.intercept + reg.slope * x + (reg.q ?? 0) * x * x })
    }
    for (const p of curve) {
      yMin = Math.min(yMin, p.y)
      yMax = Math.max(yMax, p.y)
    }
  } else {
    const lineY0 = reg.intercept + reg.slope * xMin
    const lineY1 = reg.intercept + reg.slope * xMax
    yMin = Math.min(yMin, lineY0, lineY1)
    yMax = Math.max(yMax, lineY0, lineY1)
    line = { x1: xMin, y1: lineY0, x2: xMax, y2: lineY1 }
  }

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

  line = {
    x1: sx(line.x1),
    y1: sy(line.y1),
    x2: sx(line.x2),
    y2: sy(line.y2),
  }

  if (curve) curve = curve.map((p) => ({ x: sx(p.x), y: sy(p.y) }))

  const tickValues = (min: number, max: number, count = 4) => {
    const out: number[] = []
    for (let i = 0; i <= count; i++) out.push(min + ((max - min) * i) / count)
    return out
  }

  const xTicks = tickValues(xMin, xMax).map((v) => ({
    x: sx(v),
    label: fmt(v),
  }))
  const yTicks = tickValues(yMin, yMax).map((v) => ({
    y: sy(v),
    label: fmt(v),
  }))

  return { w, h, pad, pts, line, curve, xTicks, yTicks }
}

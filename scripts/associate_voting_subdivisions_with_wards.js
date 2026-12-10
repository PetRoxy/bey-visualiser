// Oneoff: associate each 2026 voting subdivision with the city ward(s) it belongs to.
// Spatial intersection against city-wards.geojson, cross-checked against the ward
// number embedded in the first two digits of the subdivision's AREA_LONG_CODE.
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { booleanIntersects } from '@turf/boolean-intersects'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const dataDir = resolve(scriptDir, '../public/data')

const readGeojson = (p) => JSON.parse(readFileSync(p, 'utf8'))

const wards = readGeojson(resolve(dataDir, 'city-wards.geojson'))
const subs = readGeojson(
  resolve(dataDir, 'municipal-election-2026/voting-subdivisions-2026 - 4326.geojson'),
)

// Map ward long code (e.g. "07") -> ward name.
const wardByCode = new Map()
for (const w of wards.features)
  wardByCode.set(w.properties.AREA_LONG_CODE, w.properties.AREA_NAME)

let unmatched = 0
let codeMismatch = 0

for (const sub of subs.features) {
  const props = sub.properties

  // Spatial: every ward this subdivision's geometry touches.
  const spatialWards = []
  for (const w of wards.features)
    if (booleanIntersects(sub, w)) spatialWards.push(w.properties.AREA_NAME)

  // Code: ward number = first two digits of the long code (e.g. "07057" -> "07").
  const codeWard = String(props.AREA_LONG_CODE).slice(0, 2)
  const codeWardName = wardByCode.get(codeWard)

  if (spatialWards.length === 0) {
    unmatched++
    console.log(`UNMATCHED ${props.AREA_NAME} (code ward ${codeWard})`)
  } else if (codeWardName && !spatialWards.includes(codeWardName)) {
    codeMismatch++
    console.log(
      `MISMATCH ${props.AREA_NAME}: code=${codeWardName} spatial=${spatialWards.join('|')}`,
    )
  }

  props.WARD = spatialWards[0] ?? codeWardName ?? null
  props.WARDS = spatialWards
  props.WARD_BY_CODE = codeWardName ?? null
}

const out = resolve(dataDir, 'municipal-election-2026/subdivisions_with_wards.geojson')
writeFileSync(out, JSON.stringify(subs))

console.log(
  `Done: ${subs.features.length} subdivisions -> ${out}`,
  `unmatched=${unmatched} code/spatial mismatches=${codeMismatch}`,
)

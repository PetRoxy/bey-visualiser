import { readFileSync, writeFileSync } from 'node:fs'

// One-off: removes census tracts that don't overlap any City of Toronto ward.
// Expects a geojson already annotated by associate_with_wards.js (each feature
// has a "WARDS" array); a tract with no wards lies outside the city.
// Usage: node scripts/scrub_non_toronto_tracts.js <input.geojson> <output.geojson>
const [inputPath, outputPath] = process.argv.slice(2)

if (!inputPath || !outputPath) {
  console.error(
    'Usage: node scripts/scrub_non_toronto_tracts.js <input.geojson> <output.geojson>',
  )
  process.exit(1)
}

const geo = JSON.parse(readFileSync(inputPath, 'utf8'))
const before = geo.features.length

geo.features = geo.features.filter(
  (feature) => (feature.properties?.WARDS?.length ?? 0) > 0,
)

writeFileSync(outputPath, JSON.stringify(geo))
console.log(
  `Kept ${geo.features.length} of ${before} tracts (removed ${before - geo.features.length} outside Toronto) -> ${outputPath}`,
)

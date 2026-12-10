import { readFileSync, writeFileSync } from 'node:fs'

// One-off: keeps only census tracts that belong to the City of Toronto census
// subdivision (CSD 3520005). Ward-overlap scrubbing (scrub_non_toronto_tracts.js)
// leaves ~36 border tracts that spill in from neighbouring municipalities; those
// overlap a Toronto ward but aren't city tracts and have no city census data.
// The authoritative city tract list is the GeoUID column of any CSD census CSV.
// Usage: node scripts/scrub_to_toronto_csd.js <tracts.geojson> <csd-data.csv> <output.geojson>
const [geojsonPath, csvPath, outputPath] = process.argv.slice(2)

if (!geojsonPath || !csvPath || !outputPath) {
  console.error(
    'Usage: node scripts/scrub_to_toronto_csd.js <tracts.geojson> <csd-data.csv> <output.geojson>',
  )
  process.exit(1)
}

// Collect the GeoUIDs (first CSV column) that make up the City of Toronto CSD.
const csv = readFileSync(csvPath, 'utf8').trim().split('\n')
const cityTracts = new Set(
  csv.slice(1).map((line) => line.split(',')[0].trim()),
)

const geo = JSON.parse(readFileSync(geojsonPath, 'utf8'))
const before = geo.features.length
geo.features = geo.features.filter((feature) =>
  cityTracts.has(feature.properties?.CTUID),
)

writeFileSync(outputPath, JSON.stringify(geo))
console.log(
  `Kept ${geo.features.length} of ${before} tracts (removed ${before - geo.features.length} outside the City of Toronto CSD) -> ${outputPath}`,
)

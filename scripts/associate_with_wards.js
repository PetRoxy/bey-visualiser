import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { booleanIntersects } from '@turf/boolean-intersects'

// Associates any set of shape files with the set of city wards they belong to.
// Checks if any part of the geography intersects with a city ward and writes
// out the annotated geojson (each feature gains a "WARDS" property) to fileOut.
const associateWithWard = (cityWards, otherFile, fileOut) => {
  // Check both inputs are proper geojson FeatureCollections
  if (
    otherFile?.type !== 'FeatureCollection' ||
    !Array.isArray(otherFile.features)
  ) {
    throw new Error('Input file is not a GeoJSON FeatureCollection')
  }
  if (
    cityWards?.type !== 'FeatureCollection' ||
    !Array.isArray(cityWards.features)
  ) {
    throw new Error('Wards file is not a GeoJSON FeatureCollection')
  }

  for (const geography of otherFile.features) {
    const wardsBelongedTo = []
    for (const ward of cityWards.features)
      if (booleanIntersects(geography, ward)) {
        wardsBelongedTo.push(ward.properties['AREA_NAME'])
      }
    geography.properties = geography.properties ?? {}
    geography.properties['WARDS'] = wardsBelongedTo
  }

  // Write out new file.
  writeFileSync(fileOut, JSON.stringify(otherFile))
  console.log(
    `Associated ${otherFile.features.length} features with ${cityWards.features.length} wards -> ${fileOut}`,
  )
}

const scriptDir = dirname(fileURLToPath(import.meta.url))
const defaultWards = resolve(scriptDir, '../public/data/city-wards.geojson')

// Usage: node scripts/associate_with_wards.js <input.geojson> <output.geojson> [wards.geojson]
// The wards file defaults to public/data/city-wards.geojson but any geojson
// file can be passed as the optional third argument.
const [inputPath, outputPath, wardsPath = defaultWards] = process.argv.slice(2)

if (!inputPath || !outputPath) {
  console.error(
    'Usage: node scripts/associate_with_wards.js <input.geojson> <output.geojson> [wards.geojson]',
  )
  process.exit(1)
}

const readGeojson = (path) => JSON.parse(readFileSync(path, 'utf8'))

associateWithWard(readGeojson(wardsPath), readGeojson(inputPath), outputPath)

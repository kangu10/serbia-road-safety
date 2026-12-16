import { readFile } from 'node:fs/promises'
import { VectorTile } from '@mapbox/vector-tile'
import Pbf from 'pbf'
import { PMTiles } from 'pmtiles'

const [filename, expectedFile] = process.argv.slice(2)
const expected = new Map(JSON.parse(await readFile(expectedFile, 'utf8')))
const file = await readFile(filename)
const archive = new PMTiles({
  getKey: () => filename,
  getBytes: async (offset, length) => ({
    data: file.buffer.slice(file.byteOffset + offset, file.byteOffset + offset + length),
  }),
})
const header = await archive.getHeader()

// Use the browser's decoder because GDAL skips uncompressed tiles larger than 10 MiB.
for (let zoom = header.minZoom; zoom <= header.maxZoom; zoom += 1) {
  const size = 2 ** zoom
  const tileX = lon => Math.floor((lon + 180) / 360 * size)
  const tileY = lat => Math.floor((1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2 * size)
  const west = Math.max(0, tileX(header.minLon) - 1)
  const east = Math.min(size - 1, tileX(header.maxLon) + 1)
  const north = Math.max(0, tileY(header.maxLat) - 1)
  const south = Math.min(size - 1, tileY(header.minLat) + 1)
  const seen = new Set()

  for (let x = west; x <= east; x += 1) {
    for (let y = north; y <= south; y += 1) {
      const tile = await archive.getZxy(zoom, x, y)
      if (!tile) continue
      const layer = new VectorTile(new Pbf(tile.data)).layers.crashes
      for (let index = 0; index < layer.length; index += 1) {
        const { crash, municipality, weather, participants } = layer.feature(index).properties
        const properties = expected.get(crash)
        if (!properties || properties[0] !== municipality || properties[1] !== weather || properties[2] !== participants) {
          throw new Error(`Point tile ${zoom}/${x}/${y} has unexpected crash or filter data`)
        }
        seen.add(crash)
      }
    }
  }
  if (seen.size !== expected.size) throw new Error(`Zoom ${zoom} contains ${seen.size} of ${expected.size} crash IDs`)
  console.log(`Zoom ${zoom}: ${seen.size} crash points with municipality, weather and participants verified`)
}

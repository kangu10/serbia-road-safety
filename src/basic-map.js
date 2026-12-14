import { asset, loadGzip } from './data.js'
import { scaleFor } from './grid.js'
import { crashUnit, formatNumber } from './i18n.js'

const namespace = 'http://www.w3.org/2000/svg'
const create = tag => document.createElementNS(namespace, tag)
const longitudeScale = Math.cos(44 * Math.PI / 180)

export function createBasicMap(container, catalog, onLegend) {
  const svg = create('svg')
  svg.classList.add('basic-map')
  svg.setAttribute('aria-hidden', 'true')
  container.replaceChildren(svg)
  const geometry = new Map()
  let current

  function fit(bounds) {
    const [[west, south], [east, north]] = bounds
    const width = Math.max((east - west) * longitudeScale, .1)
    const height = Math.max(north - south, .1)
    const x = (west + east) * longitudeScale / 2 - width * .58
    const y = -(north + south) / 2 - height * .58
    svg.setAttribute('viewBox', [x, y, width * 1.16, height * 1.16].join(' '))
  }

  async function render(resolution, counts) {
    current = { resolution, counts }
    const request = current
    if (!geometry.has(resolution)) {
      geometry.set(resolution, loadGzip(asset(`data/grids/${resolution}.json.gz`))
        .then(response => response.json()).catch(error => {
          geometry.delete(resolution)
          throw error
        }))
    }
    const { features } = await geometry.get(resolution)
    if (request !== current) return
    const scale = scaleFor(counts.reduce((max, count) => Math.max(max, count), 0))
    const cells = document.createDocumentFragment()
    for (const feature of features) {
      const count = counts[feature.id]
      if (!count) continue
      const polygon = create('polygon')
      const color = scale.reduce((nearest, stop) =>
        Math.abs(Math.log(stop.value / count)) < Math.abs(Math.log(nearest.value / count)) ? stop : nearest)
      const points = feature.geometry.coordinates[0].map(([lon, lat]) => [lon * longitudeScale, -lat].join(','))
      polygon.setAttribute('points', points.join(' '))
      polygon.setAttribute('fill', color.color)
      const title = create('title')
      title.textContent = formatNumber(count) + ' ' + crashUnit(count)
      polygon.append(title)
      cells.append(polygon)
    }
    svg.replaceChildren(cells)
    onLegend(scale)
  }

  return {
    fit, render,
    clear() { current = undefined; svg.replaceChildren() },
    relabel() { if (current) return render(current.resolution, current.counts) },
  }
}

import { asset, loadGzip } from './data.js'

const EMPTY = { type: 'FeatureCollection', features: [] }
const COLORS = ['#f4dcad', '#efbc79', '#e28b46', '#ae482e']
const COUNT = ['to-number', ['get', 'count'], 0]
const LOG_COUNT = ['ln', ['max', 1, COUNT]]
const PREFETCH_ZOOM = .75
export const POINT_FADE = [10.9, 11.7]

const GRIDS = [
  { resolution: 4, height: 36000, fadeOut: [6.75, 7.35] },
  { resolution: 5, height: 15000, fadeOut: [7.8, 8.5] },
  { resolution: 6, height: 6500, fadeOut: [8.9, 9.6] },
  { resolution: 7, height: 2800, fadeOut: [9.95, 10.65] },
  { resolution: 8, height: 1200, fadeOut: POINT_FADE },
]

export function scaleFor(maximum) {
  if (maximum === 0) return []
  if (maximum === 1) return [{ value: 1, position: .5, color: COLORS[1] }]
  const values = [...new Set([1, Math.round(maximum ** (1 / 3)), Math.round(maximum ** (2 / 3)), maximum])]
  return values.map((value, index) => ({
    value,
    position: Math.log(value) / Math.log(maximum),
    color: COLORS[Math.round(index * (COLORS.length - 1) / (values.length - 1))],
  }))
}

function fillFor(scale) {
  if (scale.length < 2) return scale[0]?.color ?? COLORS[0]
  return ['interpolate', ['linear'], LOG_COUNT,
    ...scale.flatMap(({ value, color }) => [Math.log(value), color])]
}

function heightFor(maximum, maximumHeight) {
  // A small selection still uses proportional heights without making one crash a full-height column.
  return ['*', COUNT, maximumHeight / Math.max(maximum, 10)]
}

export function zoomBlend(zoom) {
  for (const [index, { resolution, fadeOut: [start, end] }] of GRIDS.entries()) {
    if (zoom <= start) return { grids: [{ resolution, opacity: 1 }], points: 0 }
    if (zoom >= end) continue
    const fraction = (zoom - start) / (end - start)
    const next = GRIDS[index + 1]
    const grids = [{ resolution, opacity: 1 - fraction }]
    if (next) grids.push({ resolution: next.resolution, opacity: fraction })
    return { grids, points: next ? 0 : fraction }
  }
  return { grids: [], points: 1 }
}

function blendAtPitch(weights, tilt) {
  if (weights.size !== 2 || tilt === 0) return { weights, tilt }

  // The two sets of columns share a depth buffer. Cross-fade their flat footprints between the columns.
  const [[coarse, coarseOpacity], [fine, fineOpacity]] = weights
  const opacity = coarseOpacity + fineOpacity
  const progress = fineOpacity / opacity
  const edge = tilt / 4
  const fineShare = Math.max(0, Math.min(1, (progress - edge) / (1 - 2 * edge)))
  const columnShare = Math.max(0, 1 - Math.min(progress, 1 - progress) / edge)

  return {
    weights: new Map([[coarse, opacity * (1 - fineShare)], [fine, opacity * fineShare]]),
    tilt: tilt * columnShare,
  }
}

export function createCrashGrid(map, gridCounts, { request, onUpdate, onError }) {
  const grids = GRIDS.map(({ resolution, height, fadeOut }, index) => ({
    resolution, height,
    start: GRIDS[index - 1]?.fadeOut[0] ?? -Infinity,
    end: fadeOut[1],
    sourceId: `h3-${resolution}`,
    fillId: `hex-fill-${resolution}`,
    lineId: `hex-line-${resolution}`,
    columnId: `hex-column-${resolution}`,
    opacity: 0,
  }))

  function addLayers(before) {
    for (const grid of grids) {
      grid.flatOpacity = grid.columnOpacity = 0
      grid.visibleVersion = undefined
      map.addSource(grid.sourceId, { type: 'geojson', data: EMPTY })
      map.addLayer({
        id: grid.fillId, type: 'fill', source: grid.sourceId, layout: { visibility: 'none' },
        paint: {
          'fill-color': COLORS[0],
          'fill-color-transition': { duration: 0, delay: 0 },
          'fill-opacity': 0,
          'fill-opacity-transition': { duration: 0, delay: 0 },
        },
      }, before)
      map.addLayer({
        id: grid.lineId, type: 'line', source: grid.sourceId, layout: { visibility: 'none' },
        paint: {
          'line-color': '#fff5e5', 'line-opacity': 0, 'line-width': .8,
          'line-opacity-transition': { duration: 0, delay: 0 },
        },
      }, before)
      map.addLayer({
        id: grid.columnId, type: 'fill-extrusion', source: grid.sourceId, layout: { visibility: 'none' },
        paint: {
          'fill-extrusion-color': COLORS[0],
          'fill-extrusion-color-transition': { duration: 0, delay: 0 },
          'fill-extrusion-height': 0,
          'fill-extrusion-height-transition': { duration: 0, delay: 0 },
          'fill-extrusion-opacity': 0,
          'fill-extrusion-opacity-transition': { duration: 0, delay: 0 },
        },
      }, before)
      updateSource(grid)
    }
  }

  function prepare(zoom, version) {
    for (const grid of grids) {
      if (zoom < grid.start - PREFETCH_ZOOM || zoom > grid.end + PREFETCH_ZOOM) continue
      if (!grid.geometry && !grid.loading) {
        grid.loading = loadGzip(asset(`data/grids/${grid.resolution}.json.gz`))
          .then(response => response.json()).then(data => {
            if (data.features.length !== gridCounts[grid.resolution]) throw new Error('Unexpected H3 geometry count')
            grid.geometry = data.features
            updateSource(grid)
          }).catch(onError)
      }
      if (grid.requestedVersion === version) continue
      grid.requestedVersion = version
      request({ resolution: grid.resolution, cellCount: gridCounts[grid.resolution], url: asset(`data/grids/${grid.resolution}.bin.gz`) })
    }
  }

  function applyCounts({ resolution, version, counts }) {
    const grid = grids.find(value => value.resolution === resolution)
    if (!grid || version !== grid.requestedVersion) return
    grid.counts = counts
    grid.countVersion = version
    grid.countScale = scaleFor(counts.reduce((maximum, count) => Math.max(maximum, count), 0))
    updateSource(grid)
  }

  function updateSource(grid) {
    const source = map.getSource(grid.sourceId)
    if (!source || !grid.geometry || !grid.counts) return
    const version = grid.countVersion
    if (source === grid.updatingSource && version === grid.updatingVersion) return
    grid.updatingSource = source
    grid.updatingVersion = version
    const scale = grid.countScale
    const features = []
    for (const feature of grid.geometry) {
      const count = grid.counts[feature.id]
      if (count) features.push({ ...feature, properties: { ...feature.properties, count } })
    }
    source.setData({ type: 'FeatureCollection', features }, true).then(() => {
      if (source !== map.getSource(grid.sourceId) || version !== grid.updatingVersion) return
      const color = fillFor(scale)
      map.setPaintProperty(grid.fillId, 'fill-color', color)
      map.setPaintProperty(grid.columnId, 'fill-extrusion-color', color)
      map.setPaintProperty(grid.columnId, 'fill-extrusion-height', heightFor(scale.at(-1)?.value ?? 0, grid.height))
      grid.scale = scale
      grid.visibleVersion = version
      onUpdate()
    }).catch(error => {
      if (source === map.getSource(grid.sourceId)) onError(error)
    })
  }

  function draw(desired, version) {
    const ready = grids.filter(grid => grid.visibleVersion === version && map.getLayer(grid.fillId))
    const weights = new Map()
    for (const layer of desired) {
      // Keep the closest loaded grid visible while the next resolution loads.
      const grid = ready.reduce((closest, candidate) => !closest ||
        Math.abs(candidate.resolution - layer.resolution) < Math.abs(closest.resolution - layer.resolution)
        ? candidate : closest, null)
      if (grid) weights.set(grid.resolution, (weights.get(grid.resolution) ?? 0) + layer.opacity)
    }
    const tilt = Math.min(1, Math.max(0, (map.getPitch() - 2) / 16))
    const { weights: displayWeights, tilt: columnTilt } = blendAtPitch(weights, tilt)
    for (const grid of grids) {
      if (!map.getLayer(grid.fillId)) continue
      grid.opacity = displayWeights.get(grid.resolution) ?? 0
      const flat = Math.round(grid.opacity * (1 - columnTilt) * 1000) / 1000
      const columns = Math.round(grid.opacity * columnTilt * 1000) / 1000
      setOpacity(grid.fillId, 'fill-opacity', grid.flatOpacity, flat, .73)
      setOpacity(grid.lineId, 'line-opacity', grid.flatOpacity, flat, .78)
      setOpacity(grid.columnId, 'fill-extrusion-opacity', grid.columnOpacity, columns, .9)
      grid.flatOpacity = flat
      grid.columnOpacity = columns
      grid.hitLayers = [
        { id: grid.fillId, opacity: flat }, { id: grid.columnId, opacity: columns },
      ].filter(layer => layer.opacity >= .04).sort((a, b) => b.opacity - a.opacity)
    }
    return ready.filter(grid => grid.opacity >= .04).sort((a, b) => b.opacity - a.opacity || b.resolution - a.resolution)
  }

  function setOpacity(id, property, previous, opacity, strength) {
    if (opacity === previous) return
    if (Boolean(opacity) !== Boolean(previous)) map.setLayoutProperty(id, 'visibility', opacity ? 'visible' : 'none')
    map.setPaintProperty(id, property, opacity * strength)
  }

  return { addLayers, prepare, applyCounts, draw }
}

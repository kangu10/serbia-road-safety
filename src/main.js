import maplibregl from 'maplibre-gl'
import { Protocol } from 'pmtiles'
import 'maplibre-gl/dist/maplibre-gl.css'
import { asset, dayNumber, loadCatalog, loadGzip, loadJSON } from './data.js'
import { createCrashGrid } from './grid.js'
import { createBasicMap } from './basic-map.js'
import { BELGRADE, bindCrashFilters, filterLinkParams, viewOption, viewQuery } from './crash-filters.js'
import { crashUnit, formatNumber, inCurrentScript, language, onLanguageChange, t } from './i18n.js'

const theme = getComputedStyle(document.documentElement)
const lowDensityRgb = '242, 216, 171'
const DENSITY_STOPS = [
  [0, `rgba(${lowDensityRgb}, 0)`],
  [.12, `rgb(${lowDensityRgb})`],
  [.34, '#edaa60'],
  [.62, '#d46b35'],
  [1, '#8e3523'],
]
const DENSITY_INTENSITY = [[4, .002], [6, .007], [9, .012], [12, .018], [15, .14], [18, .9]]
const MAX_DENSITY_INTENSITY = .9
const MIN_ZOOM = 4
const MAX_ZOOM = 18.4
const MAX_PITCH = 60
const CRASH_LAYERS = { points: 'crash-points', heatmap: 'crash-heatmap' }
const crashLayerIds = Object.values(CRASH_LAYERS)
const get = id => document.getElementById(id)

const ui = {
  from: get('date-from'), to: get('date-to'),
  municipality: get('map-municipality'),
  weather: get('map-weather'),
  participant: get('map-participant'),
  type: [...document.querySelectorAll('input[name="severity"]')],
  typeCounts: [0, 1, 2].map(index => get(`type-count-${index}`)),
  total: get('total'), totalUnit: get('total-unit'), mobileTotal: get('mobile-total'),
  mode: get('map-view'), basemap: get('basemap'),
  mapMessage: get('map-message'), legend: get('map-legend'), hexLegend: get('hex-legend'), pointLegend: get('point-legend'),
  heatLegend: get('heat-legend'), heatRamp: document.querySelector('.heat-ramp'),
  hexRamp: document.querySelector('.legend-bars'), hexLabels: document.querySelector('.legend-ranges'),
  zoomIn: get('zoom-in'), zoomOut: get('zoom-out'), fit: get('fit-serbia'),
  dateError: get('date-error'), filters: get('filters'), open: get('open-filters'),
  close: get('close-filters'), backdrop: get('filter-backdrop'),
}

const protocol = new Protocol()
maplibregl.addProtocol('pmtiles', protocol.tile)

let map
let basicMap
let fittedMunicipality
let catalog
let grid
let worker
let filters
let result
let mapMode = 'hexagons'
let visibleGrids = []
let primaryLayer
let legendScale
let version = 0
let styleVersion = 0
let failed = false
let popup
let translatePopup
let messageKey = ''
let selectedPopup = 0
let crashTileError = false
let gridError = false
const detailCache = new Map()
const basemapCache = new Map()
const mapboxToken = import.meta.env.VITE_MAPBOX_ACCESS_TOKEN?.trim()
const phone = matchMedia('(max-width: 760px)')
let desktopFiltersOpen = true

function showMessage(key) {
  messageKey = key
  const text = t(key)
  if (ui.mapMessage.textContent === text) return
  ui.mapMessage.textContent = text
  ui.mapMessage.hidden = !text
}

function showError(error) {
  failed = true
  ui.total.textContent = '—'
  ui.totalUnit.textContent = crashUnit(0)
  ui.mobileTotal.textContent = `— ${crashUnit(0)}`
  showMessage('Crash data could not be loaded. Reload the map to try again.')
  console.error(error)
}

function styleFor(name) {
  if (!basemapCache.has(name)) {
    const loading = loadJSON(asset(`basemaps/${name}.json`)).then(style => {
      delete style.glyphs
      if (name === 'satellite' && mapboxToken) {
        const imagery = style.layers.find(layer => layer.source === 'sentinel')
        delete style.sources.sentinel
        style.sources['mapbox-satellite'] = {
          type: 'raster',
          url: `https://api.mapbox.com/v4/mapbox.satellite.json?secure=true&access_token=${encodeURIComponent(mapboxToken)}`,
          tileSize: 256,
        }
        imagery.id = imagery.source = 'mapbox-satellite'
        delete imagery.paint
      }
      for (const layer of style.layers) {
        if (layer.type === 'symbol' && layer.layout?.['text-field']) {
          layer.layout['text-font'] = ['IBM Plex Sans']
          if (name === 'dark') {
            layer.paint = {
              ...layer.paint,
              'text-color': layer.id.startsWith('place_') ? '#deddd8' : '#bfc7c5',
              'text-halo-color': '#141918',
              'text-halo-width': 1,
            }
          }
        }
      }
      return style
    }).catch(error => {
      basemapCache.delete(name)
      throw error
    })
    basemapCache.set(name, loading)
  }
  return basemapCache.get(name).then(style => JSON.parse(JSON.stringify(style)))
}

function fitBoundsFor(municipality) {
  if (municipality === BELGRADE) return catalog.belgrade.bounds
  return municipality == null ? null : catalog.municipalityBounds[municipality]
}

function updateFitLabel() {
  const municipality = filters?.municipality
  const label = t(municipality === BELGRADE ? 'Fit Belgrade' : fitBoundsFor(municipality) ? 'Fit selected municipality' : 'Fit Serbia')
  ui.fit.title = label
  ui.fit.setAttribute('aria-label', label)
}

function fitSelection(duration = 0) {
  const { municipality } = filters
  const bounds = fitBoundsFor(municipality)
  const padding = phone.matches ? { top: 106, right: 45, bottom: 94, left: 32 } : { top: 40, right: 65, bottom: 46, left: 55 }
  updateFitLabel()
  fittedMunicipality = municipality
  map.fitBounds(bounds ?? catalog.overviewBounds, { padding, bearing: 0, pitch: 0, maxZoom: bounds ? 13 : 6.75, duration })
}

function updateCounts({ typeCounts, matching }) {
  const number = formatNumber(matching)
  const unit = crashUnit(matching)
  ui.total.textContent = number
  ui.totalUnit.textContent = unit
  ui.mobileTotal.textContent = `${number} ${unit}`
  ui.typeCounts.forEach((node, index) => { node.textContent = formatNumber(typeCounts[index]) })
  refreshMessage()
}

function refreshMessage() {
  if (failed) return
  if (result?.matching === 0) {
    showMessage('No crashes match the selected filters.')
  } else if (result && result.matching === result.unmapped) {
    showMessage('Matching crashes have no mapped location.')
  } else if (crashTileError && mapMode !== 'hexagons') {
    showMessage('Some crash tiles could not load. Reload the map to try again.')
  } else if (gridError && mapMode === 'hexagons') {
    showMessage('Some H3 cells could not load. Reload the map to try again.')
  } else if (basicMap) {
    showMessage('Basic map shown because this browser could not start WebGL.')
  } else {
    showMessage('')
  }
}

function applyFilters(preserveCamera = false) {
  const from = dayNumber(ui.from.value, catalog.epoch)
  const to = dayNumber(ui.to.value, catalog.epoch)
  if (!ui.from.validity.valid || !ui.to.validity.valid || !Number.isInteger(from) || !Number.isInteger(to) || from > to) {
    ui.dateError.textContent = t('Enter a valid start and end date within the available years.')
    ui.dateError.hidden = false
    return
  }
  ui.dateError.hidden = true
  const types = ui.type.filter(input => input.checked).map(input => Number(input.value))
  const value = ui.municipality.value
  const municipality = value === '' ? null : value === BELGRADE ? BELGRADE : Number(value)
  const municipalityIds = municipality === BELGRADE ? catalog.belgrade.municipalities : municipality === null ? null : [municipality]
  filters = {
    from, to, types, municipality, municipalityIds, weatherMask: Number(ui.weather.value),
    participantMask: Number(ui.participant.value),
    severityMask: types.reduce((mask, type) => mask | (1 << type), 0),
  }
  popup?.remove()

  version += 1
  result = undefined
  for (const id of crashLayerIds) {
    if (map?.getLayer(id)) map.setFilter(id, pointFilter())
  }
  requestCounts()
  if (basicMap) {
    const resolution = municipality === null ? 4 : municipality === BELGRADE ? 6 : 7
    basicMap.clear()
    basicMap.fit(fitBoundsFor(municipality) ?? catalog.overviewBounds)
    requestCounts({ resolution, cellCount: catalog.grids[resolution], url: asset(`data/grids/${resolution}.bin.gz`) })
    return
  }
  if (preserveCamera) {
    fittedMunicipality = municipality
    updateFitLabel()
  } else if (!get('map-page').hidden && municipality !== fittedMunicipality) {
    fitSelection(fittedMunicipality === undefined ? 0 : 350)
  }
  updatePresentation()
}

function requestCounts(grid) {
  const { from, to, severityMask, municipalityIds, weatherMask, participantMask } = filters
  worker.postMessage({
    url: asset('data/overview-index.bin.gz'), expectedRows: catalog.total,
    municipalityUrl: asset('data/municipality-index.bin.gz'),
    participantUrl: asset('data/participant-index.bin.gz'),
    version, from, to, severityMask, municipalityIds, weatherMask, participantMask, grid,
  })
}

function showGridError(error) {
  gridError = true
  refreshMessage()
  console.warn(error)
}

function pointFilter() {
  if (!filters) return null
  const { from, to, types, municipalityIds, weatherMask, participantMask } = filters
  if (!types.length) return ['==', ['get', 'severity'], -1]
  const filter = ['all', ['>=', ['get', 'day'], from], ['<=', ['get', 'day'], to], ['in', ['get', 'severity'], ['literal', types]]]
  if (municipalityIds) filter.push(['in', ['get', 'municipality'], ['literal', municipalityIds]])
  if (weatherMask) {
    const conditions = [1, 2, 4, 6].filter(condition => (condition & weatherMask) !== 0)
    filter.push(['in', ['get', 'weather'], ['literal', conditions]])
  }
  if (participantMask) {
    // MapLibre expressions use modulo to test the selected bit.
    filter.push(['>=', ['%', ['to-number', ['get', 'participants'], 0], participantMask * 2], participantMask])
  }
  if (catalog.excludedPointIds?.length) filter.push(['!', ['in', ['get', 'crash'], ['literal', catalog.excludedPointIds]]])
  return filter
}

function updateLegend(scale) {
  ui.hexLegend.hidden = mapMode !== 'hexagons' || !scale?.length
  ui.pointLegend.hidden = mapMode !== 'points'
  ui.heatLegend.hidden = mapMode !== 'heatmap'
  ui.legend.hidden = ui.hexLegend.hidden && ui.pointLegend.hidden && ui.heatLegend.hidden
  if (ui.hexLegend.hidden || scale === legendScale) return

  legendScale = scale
  const stops = scale.map(({ color, position }) => `${color} ${position * 100}%`)
  ui.hexRamp.style.background = stops.length === 1 ? scale[0].color : `linear-gradient(to right, ${stops.join(', ')})`
  ui.hexLabels.replaceChildren(...scale.map(({ value, position }) => {
    const label = element('span', formatNumber(value))
    label.style.left = `${position * 100}%`
    return label
  }))
}

function updatePresentation() {
  const zoom = map.getZoom()
  const showHexagons = mapMode === 'hexagons'
  if (showHexagons && filters) grid.prepare(zoom, version)
  visibleGrids = grid.draw(zoom, version, showHexagons)

  const crashLayer = CRASH_LAYERS[mapMode]
  if (crashLayer && map.getSource('h3-4') && !map.getLayer(crashLayer)) {
    if (!map.getSource('crashes')) {
      map.addSource('crashes', { type: 'vector', url: `pmtiles://${asset('data/crashes.pmtiles')}`, promoteId: 'crash' })
    }
    map.addLayer(mapMode === 'points' ? pointLayer() : heatLayer(), firstBasemapLabel())
  }
  for (const id of crashLayerIds) {
    const visibility = id === crashLayer ? 'visible' : 'none'
    if (map.getLayer(id) && map.getLayoutProperty(id, 'visibility') !== visibility) {
      map.setLayoutProperty(id, 'visibility', visibility)
    }
  }

  const activeGrid = visibleGrids[0]
  const layer = crashLayer ?? activeGrid?.hitLayers[0]?.id
  if (layer !== primaryLayer) popup?.remove()
  primaryLayer = layer
  updateLegend(activeGrid?.scale)
  refreshMessage()
}

function firstBasemapLabel() {
  return map.getStyle().layers.find(layer => layer.type === 'symbol' && /^(place_|label_)/.test(layer.id))?.id
}

function pointLayer() {
  const [damage, injury, fatal] = ['--damage', '--injury', '--fatal'].map(color => theme.getPropertyValue(color).trim())
  return {
    id: CRASH_LAYERS.points, type: 'circle', source: 'crashes', 'source-layer': 'crashes',
    layout: { 'circle-sort-key': ['get', 'severity'], visibility: 'none' },
    filter: pointFilter(),
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 4, 1, 9, 1.8, 12, 3.4, 16, 5.1],
      'circle-color': ['match', ['get', 'severity'], 0, damage, 1, injury, fatal],
      'circle-opacity': ['interpolate', ['linear'], ['zoom'], 4, .67, 15, .95],
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 8, 0, 12, .65, 16, .95],
      'circle-stroke-color': '#fff', 'circle-stroke-opacity': .85,
    },
  }
}

function heatmapIntensity() {
  const mappedCount = result ? result.matching - result.unmapped : 0
  // Bring sparse selections into view while preserving differences between their hotspots.
  const multiplier = mappedCount > 0 ? (catalog.mapped / mappedCount) ** .75 : 1
  return ['interpolate', ['exponential', 1.6], ['zoom'],
    ...DENSITY_INTENSITY.flatMap(([zoom, intensity]) => [zoom, Math.min(MAX_DENSITY_INTENSITY, intensity * multiplier)]),
  ]
}

function heatLayer() {
  return {
    id: CRASH_LAYERS.heatmap, type: 'heatmap', source: 'crashes', 'source-layer': 'crashes',
    layout: { visibility: 'none' },
    filter: pointFilter(),
    paint: {
      'heatmap-radius': ['interpolate', ['linear'], ['zoom'], 4, 6, 9, 12, 12, 14, 18, 28],
      'heatmap-intensity': heatmapIntensity(),
      'heatmap-intensity-transition': { duration: 0, delay: 0 },
      'heatmap-color': ['interpolate', ['linear'], ['heatmap-density'], ...DENSITY_STOPS.flat()],
      'heatmap-opacity': .82,
    },
  }
}

function addCrashLayers() {
  get('mapbox-brand').hidden = !map.getSource('mapbox-satellite')
  updateBasemapLabels()
  grid.addLayers(firstBasemapLabel())
  updatePresentation()
}

function element(tag, text, className) {
  const node = document.createElement(tag)
  if (text) node.textContent = text
  if (className) node.className = className
  return node
}

function updateBasemapLabels() {
  const names = {
    'sr-Latn': ['name:sr-Latn', 'name:latin', 'name'],
    'sr-Cyrl': ['name:sr', 'name_sr', 'name:nonlatin', 'name'],
    en: ['name:en', 'name_en', 'name:latin', 'name'],
  }
  for (const layer of map?.getStyle()?.layers ?? []) {
    const label = layer.layout?.['text-field']
    if (layer.type === 'symbol' && label && JSON.stringify(label).includes('"name"')) {
      map.setLayoutProperty(layer.id, 'text-field', ['coalesce', ...names[language].map(name => ['get', name])])
    }
  }
}

function openPopup(coordinates, content, render) {
  popup?.remove()
  const next = new maplibregl.Popup({ maxWidth: phone.matches ? 'min(288px, calc(100vw - 28px))' : '310px', offset: 9, closeOnClick: false })
    .setLngLat(coordinates).setDOMContent(content).addTo(map)
  const container = next.getElement()
  let frame
  let xOffset = 0
  let yOffset = 0
  function alignPopup() {
    if (frame !== undefined) return
    frame = requestAnimationFrame(() => {
      frame = undefined
      // Even with integer map coordinates, the percentage-based anchor can land between pixels.
      const { left, top } = container.getBoundingClientRect()
      const ratio = window.devicePixelRatio || 1
      xOffset += Math.round(left * ratio) / ratio - left
      yOffset += Math.round(top * ratio) / ratio - top
      container.style.left = `${xOffset}px`
      container.style.top = `${yOffset}px`
    })
  }
  const contents = new ResizeObserver(alignPopup)
  contents.observe(container)
  map.on('moveend', alignPopup)
  map.on('resize', alignPopup)
  popup = next
  translatePopup = () => {
    container.querySelector('.maplibregl-popup-close-button')?.setAttribute('aria-label', t('Close popup'))
    render()
  }
  translatePopup()
  next.on('close', () => {
    contents.disconnect()
    map.off('moveend', alignPopup)
    map.off('resize', alignPopup)
    if (frame !== undefined) cancelAnimationFrame(frame)
    if (popup === next) {
      popup = null
      translatePopup = null
      selectedPopup += 1
    }
  })
}

function openHex(event, feature, center = event.lngLat) {
  const count = feature.properties.count
  const content = element('div', '', 'popup-body')
  const heading = element('h3')
  const jump = element('button', '', 'popup-action')
  jump.type = 'button'
  jump.onclick = () => {
    map.easeTo({ center, zoom: Math.max(map.getZoom(), 12), duration: 450 })
    setMapMode('points')
  }
  content.append(heading, jump)
  openPopup(event.lngLat, content, () => {
    heading.textContent = `${formatNumber(count)} ${crashUnit(count)}`
    jump.textContent = t('Show points here')
  })
}

async function getCrashDetails(id) {
  const block = Math.floor(id / catalog.detailsBlockSize)
  if (!detailCache.has(block)) {
    const task = loadGzip(asset(`data/details/${block}.json.gz`)).then(response => response.json()).catch(error => {
      detailCache.delete(block)
      throw error
    })
    if (detailCache.size >= 32) detailCache.delete(detailCache.keys().next().value)
    detailCache.set(block, task)
  }
  const details = (await detailCache.get(block))[id]
  if (!details) throw new Error(`No details for crash ${id}`)
  return details
}

function popupWeather(weather) {
  const section = element('div', '', 'popup-weather')
  const readings = element('dl')
  const snow = weather.snowfallWaterEquivalentMm
  const rain = weather.rainMm ?? (Number.isFinite(weather.precipitationMm)
    ? Math.max(0, Math.round((weather.precipitationMm - (snow ?? 0)) * 100) / 100)
    : undefined)
  for (const [label, value, unit] of [
    ['Temperature', weather.temperatureC, '°C'],
    ['Rain', rain > 0 ? rain : undefined, 'mm'],
    ['Snowfall (water equivalent)', snow > 0 ? snow : undefined, 'mm'],
  ]) {
    if (!Number.isFinite(value)) continue
    readings.append(element('dt', t(label)), element('dd', `${formatNumber(value)} ${unit}`))
  }
  if (rain === 0 && !(snow > 0)) readings.append(element('dt', t('Weather')), element('dd', t('Dry')))
  section.append(readings)
  return section
}

function openCrashes(anchor, crashes) {
  let index = 0
  const content = element('div', '', 'crash-popup')
  const body = element('div', '', 'popup-body')
  content.append(body)
  const counter = element('span')
  let previous, next
  if (crashes.length > 1) {
    const navigation = element('div', '', 'popup-paging')
    previous = element('button', '‹', 'icon-button')
    next = element('button', '›', 'icon-button')
    previous.type = next.type = 'button'
    previous.onclick = () => { index = (index + crashes.length - 1) % crashes.length; render() }
    next.onclick = () => { index = (index + 1) % crashes.length; render() }
    navigation.append(previous, counter, next)
    content.append(navigation)
  }
  openPopup(anchor, content, render)

  async function render() {
    counter.textContent = `${formatNumber(index + 1)} ${t('of')} ${formatNumber(crashes.length)}`
    previous?.setAttribute('aria-label', t('Previous crash'))
    next?.setAttribute('aria-label', t('Next crash'))
    body.replaceChildren(element('p', t('Loading crash…'), 'popup-meta'))
    const token = ++selectedPopup
    try {
      const crash = await getCrashDetails(crashes[index])
      if (token !== selectedPopup) return
      const date = new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : language, { dateStyle: 'medium', timeZone: 'UTC' })
        .format(new Date(crash.when.slice(0, 10)))
      const when = `${date} · ${crash.when.slice(11, 16)}`
      body.replaceChildren(
        element('h3', t(crash.type)), element('p', `${inCurrentScript(crash.place)} · ${when}`, 'popup-meta'),
      )
      if (crash.weather) body.append(popupWeather(crash.weather))
      const shown = new Map()
      for (const [participantsEn, detailEn, participantsSr, detailSr] of crash.details) {
        const participants = language === 'en' ? participantsEn
          : participantsSr ? inCurrentScript(participantsSr.toLowerCase().replace(/^sn\b/, 'Saobraćajna nezgoda')) : participantsEn
        const detail = language === 'en' || !detailSr ? detailEn : inCurrentScript(detailSr)
        if (shown.get(participants)?.has(detail)) continue
        if (!shown.has(participants)) shown.set(participants, new Set())
        shown.get(participants).add(detail)
        const item = element('div', '', 'popup-detail')
        item.append(element('p', participants, 'popup-meta'), element('p', detail))
        body.append(item)
      }
      if (crash.location === 'decimal_restored_review') {
        body.append(element('p', t('Recovered location · review pending'), 'popup-review'))
      }
    } catch (error) {
      if (token !== selectedPopup) return
      body.replaceChildren(element('p', t('Crash details could not load.'), 'popup-meta'))
      console.error(error)
    }
  }
}

function handleMapClick(event) {
  if (mapMode === 'points' && map.getLayer(CRASH_LAYERS.points)) {
    const { x, y } = event.point
    const radius = matchMedia('(pointer: coarse)').matches ? 9 : 5
    const hits = map.queryRenderedFeatures([[x - radius, y - radius], [x + radius, y + radius]], { layers: [CRASH_LAYERS.points] })
    const candidates = new Map()
    for (const hit of hits) {
      const id = hit.properties.crash
      const point = map.project(hit.geometry.coordinates)
      const distance = Math.hypot(x - point.x, y - point.y)
      const previous = candidates.get(id)
      if (!previous || distance < previous.distance) candidates.set(id, { distance, coordinates: hit.geometry.coordinates })
    }
    const ranked = [...candidates].sort((a, b) => a[1].distance - b[1].distance)
    if (ranked.length) {
      openCrashes(ranked[0][1].coordinates, ranked.map(([id]) => id))
      return
    }
  }
  for (const grid of visibleGrids) {
    for (const { id } of grid.hitLayers) {
      if (!map.getLayer(id)) continue
      const [hex] = map.queryRenderedFeatures(event.point, { layers: [id] })
      if (hex) {
        const ring = id === grid.columnId && grid.featureById.get(hex.id)?.geometry.coordinates[0]
        // A click on a raised face can project to a different cell at ground level.
        const center = ring && ring.slice(0, -1).reduce(([lon, lat], point) => [
          lon + point[0] / (ring.length - 1), lat + point[1] / (ring.length - 1),
        ], [0, 0])
        openHex(event, hex, center || event.lngLat)
        return
      }
    }
  }
  popup?.remove()
}

function setFilterDrawer(open, focus = true) {
  const sheetOpen = phone.matches && open
  if (!phone.matches) desktopFiltersOpen = open
  get('map-page').classList.toggle('filters-collapsed', !phone.matches && !open)
  ui.filters.classList.toggle('is-open', sheetOpen)
  ui.backdrop.hidden = !sheetOpen
  ui.open.setAttribute('aria-expanded', String(open))
  ui.mobileTotal.setAttribute('aria-hidden', String(open))
  get('map-panel').inert = sheetOpen
  if (focus && phone.matches) (open ? ui.close : ui.open).focus()
  resizeMap()
}

function setMapMode(mode) {
  mapMode = mode
  ui.mode.value = mode
  popup?.remove()
  map.getCanvas().style.cursor = ''
  updatePresentation()
}

function bindControls() {
  ui.open.onclick = () => setFilterDrawer(ui.open.getAttribute('aria-expanded') !== 'true')
  ui.close.onclick = ui.backdrop.onclick = () => setFilterDrawer(false)
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && ui.filters.classList.contains('is-open')) setFilterDrawer(false)
  })
  phone.addEventListener('change', () => setFilterDrawer(!phone.matches && desktopFiltersOpen, false))
  setFilterDrawer(!phone.matches && desktopFiltersOpen, false)
  get('filter-form').addEventListener('submit', event => event.preventDefault())
  bindCrashFilters({
    from: ui.from, to: ui.to, types: ui.type, municipality: ui.municipality, municipalities: catalog.municipalities,
    weather: ui.weather, hasWeather: catalog.weatherFilter,
    participant: ui.participant, participantTypes: catalog.participantTypes,
    hasBelgrade: Boolean(catalog.belgrade?.municipalities.length),
    firstDate: catalog.firstDate, lastDate: catalog.lastDate, onChange: applyFilters,
  })
  ui.mode.onchange = () => setMapMode(ui.mode.value)
  const densityLegendStops = DENSITY_STOPS.slice(1).map(([density, color]) => `${color} ${density * 100}%`)
  ui.heatRamp.style.background = `linear-gradient(to right, ${densityLegendStops.join(', ')})`
  ui.zoomIn.onclick = () => map.zoomIn({ duration: 250 })
  ui.zoomOut.onclick = () => map.zoomOut({ duration: 250 })
  ui.fit.onclick = () => { popup?.remove(); fitSelection(350) }
  let activeStyle = ui.basemap.value
  ui.basemap.onchange = async () => {
    const name = ui.basemap.value
    const current = ++styleVersion
    try {
      const style = await styleFor(name)
      if (current !== styleVersion) return
      popup?.remove()
      map.setStyle(style, { diff: false })
      activeStyle = name
    } catch (error) {
      if (current !== styleVersion) return
      ui.basemap.value = activeStyle
      showMessage('This basemap could not load. Choose another style.')
      console.warn(error)
    }
  }
}

function cameraFromLink() {
  const values = viewQuery.get('camera')?.split(',')
  if (values?.length !== 5 || values.some(value => !value.trim())) return
  const numbers = values.map(Number)
  if (!numbers.every(Number.isFinite)) return
  const [lng, lat, zoom, bearing, pitch] = numbers
  if (Math.abs(lng) > 180 || Math.abs(lat) > 85.051129 || Math.abs(bearing) > 180
    || zoom < MIN_ZOOM || zoom > MAX_ZOOM || pitch < 0 || pitch > MAX_PITCH) return
  return { center: [lng, lat], zoom, bearing, pitch }
}

function startInteractiveMap(style, camera) {
  map = new maplibregl.Map({
    container: 'map', style, center: [20.8, 44.1], zoom: 6,
    ...camera,
    minZoom: MIN_ZOOM, maxZoom: MAX_ZOOM, maxPitch: MAX_PITCH,
    dragRotate: true, pitchWithRotate: true, touchPitch: true,
    renderWorldCopies: false, attributionControl: { compact: true },
    locale: {
      'Map.Title': t('Map'),
      'Popup.Close': t('Close popup'),
      'AttributionControl.ToggleAttribution': t('Toggle attribution'),
    },
    canvasContextAttributes: { antialias: false },
  })
  grid = createCrashGrid(map, catalog.grids, catalog.gridTiles, { request: requestCounts, onUpdate: updatePresentation, onError: showGridError })
  map.touchZoomRotate.disableRotation()
  map.on('style.load', addCrashLayers)
  map.on('zoom', () => updatePresentation())
  map.on('pitch', () => updatePresentation())
  map.on('moveend', () => updatePresentation())
  map.on('click', handleMapClick)
  map.on('mousemove', event => {
    const layers = visibleGrids.flatMap(({ hitLayers }) => hitLayers.map(({ id }) => id))
    if (mapMode === 'points') layers.push(CRASH_LAYERS.points)
    const visibleLayers = layers.filter(layer => map.getLayer(layer))
    const interactive = visibleLayers.length && map.queryRenderedFeatures(event.point, { layers: visibleLayers }).length > 0
    map.getCanvas().style.cursor = interactive ? 'pointer' : ''
  })
  map.on('error', event => {
    if (event.sourceId === 'crashes' || event.error?.message?.includes('crashes.pmtiles')) {
      crashTileError = true
      refreshMessage()
    }
    console.warn(event.error)
  })
}

async function initialize() {
  document.fonts?.load('400 16px "IBM Plex Sans"', 'Belgrade Београд Niš Čačak Đ Š Ž').catch(console.warn)
  ui.basemap.value = viewOption(ui.basemap, 'basemap') ?? ui.basemap.value
  const camera = cameraFromLink()
  const [metadata, style] = await Promise.all([
    loadCatalog(), styleFor(ui.basemap.value),
  ])
  catalog = metadata
  try {
    startInteractiveMap(style, camera)
    mapMode = viewOption(ui.mode, 'view') ?? mapMode
    ui.mode.value = mapMode
  } catch (error) {
    if (!/webgl/i.test(error.message)) throw error
    console.warn(error)
    basicMap = createBasicMap(get('map'), catalog, updateLegend)
    document.querySelector('.map-options').hidden = true
    document.querySelector('.zoom-controls').hidden = true
    ui.fit.hidden = true
  }
  worker = new Worker(new URL('./overview-worker.js', import.meta.url), { type: 'module' })
  worker.onmessage = ({ data }) => {
    if (data.version !== version) return
    if (data.resolution !== undefined) {
      if (data.error) showGridError(new Error(data.error))
      else if (basicMap) {
        gridError = false
        basicMap.render(data.resolution, data.counts).then(refreshMessage).catch(showGridError)
      } else grid.applyCounts(data)
      return
    }
    if (data.error) { showError(new Error(data.error)); return }
    failed = false
    result = data
    if (map?.getLayer(CRASH_LAYERS.heatmap)) {
      map.setPaintProperty(CRASH_LAYERS.heatmap, 'heatmap-intensity', heatmapIntensity())
    }
    updateCounts(data)
  }
  worker.onerror = event => showError(new Error(event.message))
  bindControls()
  for (const control of [ui.from, ui.to, ...ui.type, ui.municipality]) control.disabled = false
  if (map) for (const control of [ui.mode, ui.basemap, ui.zoomIn, ui.zoomOut, ui.fit]) control.disabled = false
  applyFilters(Boolean(camera))
}

export function mapLinkParams() {
  if (!filters) return null
  const params = filterLinkParams(catalog.municipalities)
  if (map) {
    const { lng, lat } = map.getCenter().wrap()
    const angles = [map.getZoom(), map.getBearing(), map.getPitch()].map(value => value.toFixed(2))
    params.set('view', mapMode)
    params.set('basemap', ui.basemap.value)
    params.set('camera', [lng.toFixed(5), lat.toFixed(5), ...angles].join(','))
  }
  return params
}

export function resizeMap() {
  if (!map || get('map-page').hidden) return
  map.resize()
  if (filters && fittedMunicipality !== filters.municipality) fitSelection()
}

export function closeMapFilters() {
  if (phone.matches) setFilterDrawer(false, false)
}

export function startMap() {
  return initialize().catch(showError)
}

onLanguageChange(() => {
  const message = messageKey
  updateFitLabel()
  if (result) updateCounts(result)
  else if (failed) {
    ui.totalUnit.textContent = crashUnit(0)
    ui.mobileTotal.textContent = `— ${crashUnit(0)}`
  }
  if (!ui.dateError.hidden) ui.dateError.textContent = t('Enter a valid start and end date within the available years.')
  showMessage(message)
  const scale = legendScale
  legendScale = null
  updateLegend(scale)
  updateBasemapLabels()
  basicMap?.relabel()?.catch(showGridError)
  map?.getCanvas().setAttribute('aria-label', t('Map'))
  ui.legend.closest('.map-panel').querySelector('.maplibregl-ctrl-attrib-button')
    ?.setAttribute('aria-label', t('Toggle attribution'))
  translatePopup?.()
})

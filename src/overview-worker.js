import { loadGzip } from './data.js'

const RECORD_SIZE = 4
const memberships = new Map()
let records
let municipalityIndex
let participantIndex
let selection

function readIndex(url, length) {
  return loadGzip(url).then(response => response.arrayBuffer()).then(buffer => {
    if (buffer.byteLength !== length) throw new Error('Unexpected crash index size')
    return new DataView(buffer)
  })
}

async function selectCrashes({
  url, municipalityUrl, participantUrl, expectedRows, from, to, severityMask, municipalityIds, weatherMask, participantMask,
}) {
  records ??= readIndex(url, expectedRows * RECORD_SIZE).catch(error => {
    records = undefined
    throw error
  })
  if (municipalityIds) {
    municipalityIndex ??= readIndex(municipalityUrl, expectedRows * 2).catch(error => {
      municipalityIndex = undefined
      throw error
    })
  }
  if (participantMask) {
    participantIndex ??= readIndex(participantUrl, expectedRows).catch(error => {
      participantIndex = undefined
      throw error
    })
  }
  const [rows, municipalities, participants] = await Promise.all([
    records, municipalityIds ? municipalityIndex : null, participantMask ? participantIndex : null,
  ])
  const selected = new Set(municipalityIds)
  const mapped = new Uint32Array(expectedRows)
  const typeCounts = [0, 0, 0]
  let matching = 0
  let unmapped = 0
  let mappedCount = 0

  for (let index = 0; index < expectedRows; index += 1) {
    const offset = index * RECORD_SIZE
    const day = rows.getUint16(offset, true)
    if (day < from || day > to) continue
    if (municipalities && !selected.has(municipalities.getUint16(index * 2, true))) continue
    const flags = rows.getUint8(offset + 3)
    if (weatherMask && !(weatherMask & (flags >> 1))) continue
    if (participants && !(participantMask & participants.getUint8(index))) continue
    const type = rows.getUint8(offset + 2)
    typeCounts[type] += 1
    if (!(severityMask & (1 << type))) continue
    matching += 1
    if (flags & 1) mapped[mappedCount++] = index
    else unmapped += 1
  }
  return { matching, unmapped, typeCounts, mapped: mapped.subarray(0, mappedCount) }
}

function readMembership(url, length) {
  if (!memberships.has(url)) {
    memberships.set(url, readIndex(url, length).catch(error => {
      memberships.delete(url)
      throw error
    }))
  }
  return memberships.get(url)
}

self.onmessage = async ({ data }) => {
  const { version, grid, expectedRows } = data
  try {
    if (selection?.version !== version) selection = { version, result: selectCrashes(data) }
    const { mapped, ...summary } = await selection.result
    if (version !== selection.version) return
    if (!grid) {
      self.postMessage({ version, ...summary })
      return
    }

    const indexSize = grid.indexSize ?? 2
    const index = await readMembership(grid.url, expectedRows * indexSize)
    if (version !== selection.version) return
    const counts = new Uint32Array(grid.cellCount)
    for (const row of mapped) {
      const offset = row * indexSize
      const cell = indexSize === 4 ? index.getUint32(offset, true) : index.getUint16(offset, true)
      if (cell >= counts.length) throw new Error('Invalid H3 cell membership')
      counts[cell] += 1
    }
    self.postMessage({ version, resolution: grid.resolution, counts }, [counts.buffer])
  } catch (error) {
    self.postMessage({ version, resolution: grid?.resolution, error: error.message })
  }
}

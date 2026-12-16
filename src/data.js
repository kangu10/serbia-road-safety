import { gunzipSync } from 'fflate'

// Page and worker URLs differ. Resolve public assets from the preview entry page.
const base = globalThis.document && new URL(import.meta.env.BASE_URL, document.baseURI).href
let catalog

export function asset(path) {
  return new URL(path, base).href
}

export function loadCatalog() {
  catalog ??= loadJSON(asset('data/catalog.json')).catch(error => {
    catalog = undefined
    throw error
  })
  return catalog
}

export async function loadJSON(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Could not load ${new URL(url).pathname} (${response.status})`)
  return response.json()
}

export async function loadGzip(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Could not load ${new URL(url).pathname} (${response.status})`)
  const bytes = await response.arrayBuffer()
  const signature = new Uint8Array(bytes, 0, Math.min(2, bytes.byteLength))
  if (signature[0] !== 0x1f || signature[1] !== 0x8b) return new Response(bytes)
  if (typeof DecompressionStream !== 'function') {
    return new Response(gunzipSync(new Uint8Array(bytes)))
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Response(stream)
}

export function dayNumber(isoDate, epoch) {
  return (Date.parse(isoDate) - Date.parse(epoch)) / 86_400_000
}

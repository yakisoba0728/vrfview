/** Optional same-origin pack. User-picked files never reach this downloader. */
import { ViewerError } from '../i18n.js'
import { bundleUrl } from '../reader.js'
import type { Sources } from './sidecars.js'
import { glbLimit } from './glb-data.js'
import { manifestLimit, mapPath } from './manifest.js'

export function localMapUrl(base: string, file?: string, directory = './maps-3d/') {
  const root = new URL(directory, base)
  if (root.origin !== new URL(base).origin || root.search || root.hash) throw new ViewerError('map3dManifest')
  if (!root.pathname.endsWith('/')) root.pathname += '/'
  const path = file === undefined ? 'maps-manifest.json' : mapPath(file)
  const url = new URL(path, root)
  if (!/^https?:$/.test(root.protocol) || url.origin !== root.origin || !url.pathname.startsWith(root.pathname) ||
      url.username || url.password || url.search || url.hash) throw new ViewerError('map3dManifest')
  return url
}

export async function downloadMap(signal: AbortSignal, file?: string, directory?: string) {
  const limit = file ? glbLimit : manifestLimit
  const response = await fetch(localMapUrl(location.href, file, directory), {
    mode: 'same-origin', credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(file ? 120000 : 8000)]),
  })
  if (!response.ok || !response.body) throw new ViewerError('map3dRead')
  const reader = response.body.getReader()
  const pieces: BlobPart[] = []
  let size = 0
  try {
    if (Number(response.headers.get('Content-Length')) > limit) throw new ViewerError('map3dLimit')
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) throw new ViewerError('map3dLimit')
      pieces.push(value)
    }
    return new File(pieces, file?.split('/').at(-1) ?? 'maps-manifest.json')
  } finally {
    await reader.cancel().catch(() => {})
  }
}

/** With no explicit opt-in, this is called only after selecting a matching
 * nonempty manifest entry. A file URL selects just that file, never a probe
 * for an unrequested sibling. Directories are relative to the viewer URL. */
export function sidecarSources(signal: AbortSignal, directory?: string, explicit?: string | null): Sources {
  if (explicit === 'off') return {}
  const base = explicit ? bundleUrl(explicit, location.href) :
    new URL('../metadata/', localMapUrl(location.href, undefined, directory))
  if (base.search || base.hash) throw new Error('Invalid metadata URL')
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(8000)])
  const source = (url: URL) => ({ url: url.href, request: fetch.bind(globalThis), signal: timeout })
  if (/\.json$/i.test(base.pathname)) {
    return /\/ability-specs\.json$/i.test(base.pathname) ? { specs: source(base) } : { calibration: source(base) }
  }
  if (!base.pathname.endsWith('/')) base.pathname += '/'
  return { calibration: source(new URL('map-calibration.json', base)), specs: source(new URL('ability-specs.json', base)) }
}

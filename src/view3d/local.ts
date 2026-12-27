/** Optional same-origin pack. User-picked files never reach this downloader. */
import { ViewerError } from '../i18n.js'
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

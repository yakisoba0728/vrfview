import { ViewerError } from '../i18n.js'
import { glbLimit, parseGlb } from './glb.js'
import type { MapEntry } from './manifest.js'

type Input = { file: File, entry?: MapEntry }

self.onmessage = async ({ data: { file, entry } }: MessageEvent<Input>) => {
  try {
    if (file.size > glbLimit) throw new ViewerError('map3dLimit')
    if (entry?.bytes !== undefined && entry.bytes !== file.size) throw new ViewerError('map3dIntegrity')
    const buffer = await file.arrayBuffer()
    if (entry?.sha256) {
      if (!crypto.subtle) throw new ViewerError('map3dDigest')
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer))
      const hex = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('')
      if (hex !== entry.sha256) throw new ViewerError('map3dIntegrity')
    }
    const scene = parseGlb(buffer)
    if (entry?.triangles !== undefined && entry.triangles !== scene.triangles) throw new ViewerError('map3dIntegrity')
    const transfer: Transferable[] = []
    for (const batch of scene.batches) {
      transfer.push(batch.vertices.buffer)
      if (batch.indices) transfer.push(batch.indices.buffer)
    }
    self.postMessage({ scene }, { transfer })
  } catch (reason) {
    const error = reason instanceof ViewerError ? reason.notice.key : 'map3dRead'
    self.postMessage({ error })
  }
}

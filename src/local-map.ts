/** Browser-only storage for a user image. Never persist its object URL. */
import { decodeImage } from './assets.js'
import type { ImageLayer } from './assets.js'
import { calibration, neutral } from './geometry.js'
import type { Orientation } from './geometry.js'
import { finite, record } from './model.js'

export type LocalMap = ImageLayer & { blob: Blob, orientation: Orientation }
type SavedMap = Omit<LocalMap, 'image'>

export function savedMap(row: unknown): SavedMap {
  if (!record(row) || !(row.blob instanceof Blob) || !finite(row.opacity) || row.opacity < 0 || row.opacity > 1) {
    throw new Error('Invalid map metadata')
  }
  const value = row.orientation ?? neutral()
  if (!record(value) || !finite(value.rotation) || ![0, 90, 180, 270].includes(value.rotation) ||
      typeof value.flipX !== 'boolean' || typeof value.flipY !== 'boolean') throw new Error('Invalid map orientation')
  const { rotation, flipX, flipY } = value
  return { blob: row.blob, opacity: row.opacity, orientation: { rotation, flipX, flipY },
    transform: calibration({ affine: row.transform }) }
}

function mapStore(key: string, mode: 'save' | 'load' | 'remove', value?: SavedMap) {
  return new Promise<unknown>((resolve, reject) => {
    const open = indexedDB.open('vrfview-local-maps', 1)
    let blocked = false
    open.onupgradeneeded = () => open.result.createObjectStore('maps')
    open.onblocked = () => { blocked = true; reject(new Error('Map storage blocked')) }
    open.onerror = () => reject(open.error)
    open.onsuccess = () => {
      const db = open.result
      try {
        if (blocked) return
        const tx = db.transaction('maps', mode === 'load' ? 'readonly' : 'readwrite')
        const store = tx.objectStore('maps')
        const result = mode === 'load' ? store.get(key) : mode === 'save' ? store.put(value, key) : store.delete(key)
        tx.oncomplete = () => resolve(result.result)
        tx.onabort = () => reject(tx.error)
      } catch (reason) { reject(reason) }
      finally { db.close() } // IndexedDB finishes any active transaction before closing.
    }
  })
}

export async function saveMap(key: string, layer?: LocalMap) {
  return layer ? mapStore(key, 'save', savedMap(layer)) : mapStore(key, 'remove')
}

export async function restoreMap(key: string): Promise<LocalMap | undefined> {
  const row = await mapStore(key, 'load')
  if (row === undefined) return
  const data = savedMap(row)
  return { ...data, image: await decodeImage(data.blob) }
}

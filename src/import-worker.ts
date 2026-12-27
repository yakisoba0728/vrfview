import { errorNotice } from './i18n.js'
import { loadFiles } from './importers.js'

self.onmessage = async ({ data }: MessageEvent<File[]>) => {
  try {
    const bundle = await loadFiles(data, progress => self.postMessage({ progress }))
    const transfer: ArrayBuffer[] = []
    for (const track of bundle.tracks) {
      const samples = new Float64Array(track.samples)
      track.samples = samples
      transfer.push(samples.buffer)
    }
    self.postMessage({ bundle }, { transfer })
  } catch (error) {
    self.postMessage({ error: errorNotice(error) })
  }
}

import { errorNotice } from './i18n.js'
import { loadFiles } from './importers.js'

self.onmessage = async ({ data }: MessageEvent<File[]>) => {
  try {
    const bundle = await loadFiles(data, progress => self.postMessage({ progress }))
    self.postMessage({ bundle })
  } catch (error) {
    self.postMessage({ error: errorNotice(error) })
  }
}

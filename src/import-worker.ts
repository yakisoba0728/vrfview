import { loadFiles } from './importers.js'

self.onmessage = async ({ data }: MessageEvent<File[]>) => {
  try {
    const bundle = await loadFiles(data, progress => self.postMessage({ progress }))
    self.postMessage({ bundle })
  } catch (error) {
    self.postMessage({ error: error instanceof Error ? error.message : 'Unable to read replay' })
  }
}

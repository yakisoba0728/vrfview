import { decodeWorker } from './decode.js'
import type { Host } from './types.js'

decodeWorker(globalThis as unknown as Host, async () => (await import('./module.js')).loadDecoder())

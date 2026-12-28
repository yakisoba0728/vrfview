import { validationWorker } from './validate.js'
import type { Host } from './types.js'

validationWorker(globalThis as unknown as Host)

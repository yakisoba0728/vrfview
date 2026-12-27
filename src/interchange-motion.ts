import { record, spatial, STRIDE, timestamp } from './model.js'
import type { Row } from './interchange.js'
import { sampleAfter } from './motion.js'

/** Keep a provisional tail until the next sample rules out a gap, jump or replay boundary. */
export class MotionReader {
  private pinned = new Map<number, number>()
  private lastBody = new Map<number, number>()
  private boundaries: number[]

  constructor(private tracks: Map<number, number[]>, private owners: Map<number, number>,
    boundaries: number[], private diag: Record<string, number>) {
    this.boundaries = boundaries.sort((a, b) => a - b)
  }

  receive(r: Row) {
    const id = r.shooter_character_net_guid ?? r.character_net_guid, t = r.time_ms
    const pos = record(r.position) ? r.position : undefined
    const x = pos?.x ?? r.pos_x, y = pos?.y ?? r.pos_y, z = pos?.z ?? r.pos_z
    if (!timestamp(id) || !id || !timestamp(t) || !spatial(x) || !spatial(y) || !spatial(z) || !spatial(r.yaw) || !spatial(r.pitch)) {
      this.diag.skippedMovement++
      this.diag.nonFinite += [t, x, y, z, r.yaw, r.pitch].filter(n => typeof n === 'number' && !Number.isFinite(n)).length
      return 0
    }
    if (Math.abs(x + 50000) <= 2000 && Math.abs(z + 49900) <= 2000) {
      this.diag.parked++
      return 0
    }
    let samples = this.tracks.get(id)
    if (!samples) this.tracks.set(id, samples = [])
    const last = samples.length - STRIDE
    if (last >= 0 && t < samples[last]) {
      this.diag.skippedMovement++
      return 0
    }
    const owner = this.owners.get(id), previous = owner && this.lastBody.get(owner)
    const changed = previous && previous !== id
    if (owner && previous !== id) {
      if (previous) this.pinned.set(previous, this.tracks.get(previous)!.at(-STRIDE)!)
      this.lastBody.set(owner, id)
    }
    if (last >= 0 && samples[last] === t) {
      samples.length = last
      this.diag.duplicateTimes++
    } else if (last >= 0) {
      const prev = samples[last]
      if (changed || t - prev > 1000 || Math.abs(x - samples[last + 1]) >= 500 || Math.abs(y - samples[last + 2]) >= 500 ||
          Math.abs(z - samples[last + 3]) >= 500 || this.boundaries[sampleAfter(this.boundaries, prev, 1)] <= t) {
        this.pinned.set(id, t)
      } else if (last >= STRIDE && this.pinned.get(id) !== prev &&
          Math.floor(prev * 12 / 1000) === Math.floor(samples[last - STRIDE] * 12 / 1000)) samples.length = last
    }
    samples.push(t, x, y, z, r.yaw, r.pitch)
    return t
  }
}

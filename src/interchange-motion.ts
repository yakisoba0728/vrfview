import { record, spatial, STRIDE, timestamp } from './model.js'
import type { Track, Vec } from './model.js'
import { vector } from './interchange.js'
import type { Resolve, Row } from './interchange.js'
import { sampleAfter } from './motion.js'

export type Reset = {
  t: number, body: number, at: Vec, yaw: number, packet?: number, projected?: boolean
  life: { end?: number, closePacket?: number }
}
type Tail = { id: number, t: number, x: number, y: number, z: number, yaw: number, pitch: number }

export function resetPose(t: number, payload: Row) {
  const body = payload.ShooterCharacter, at = vector(payload.Translation)
  const rot = vector(payload['249']), scale = vector(payload.Scale3D)
  if (!timestamp(body) || !body || !at || !rot || rot[0] || rot[1] || Math.abs(rot[2]) > 1 || !scale?.every(v => v === 1)) return
  return { t, body, at, yaw: (360 + 360 * Math.asin(rot[2]) / Math.PI) % 360 }
}

/** Keep a provisional tail until the next sample rules out a gap, jump or replay boundary. */
export class MotionReader {
  private pinned = new Map<number, number>()
  private lastBody = new Map<number, number>()
  private boundaries: number[]
  private resets = new Map<number, Reset[]>()
  private boundariesByOwner: Reset[] = []
  private pending = new Map<number, Tail>()

  constructor(private tracks: Map<number, number[]>, private owners: Map<number, number>,
    boundaries: number[], private diag: Record<string, number>, resets: Reset[]) {
    for (const pose of resets.sort((a, b) => a.t - b.t || (a.packet ?? 0) - (b.packet ?? 0))) {
      const owner = owners.get(pose.body)
      if (!owner) continue
      this.boundariesByOwner.push(pose)
      boundaries.push(pose.t)
      const list = this.resets.get(owner) ?? []
      list.push(pose)
      this.resets.set(owner, list)
    }
    this.boundaries = boundaries.sort((a, b) => a - b)
  }

  attachCuts(resolve: Resolve, tracks: Track[]) {
    let count = 0
    const byPlayer = new Map(tracks.map(track => [track.p, track]))
    for (const { body, t, projected } of this.boundariesByOwner) {
      const p = resolve(body)
      const track = p && byPlayer.get(p)
      if (!track) continue
      const offset = sampleAfter(track.samples, t) - STRIDE
      if (offset < 0) continue
      if (track.samples[offset] === t) {
        if (projected) count++
        if (offset) (track.cuts ??= []).push(t)
      } else if (track.gaps?.at(-1) !== t) (track.gaps ??= []).push(t)
    }
    for (const track of tracks) if (track.cuts) track.cuts = [...new Set(track.cuts)].sort((a, b) => a - b)
    return count
  }

  receive(r: Row) {
    const id = r.shooter_character_net_guid ?? r.character_net_guid, t = r.time_ms
    const pos = record(r.position) ? r.position : undefined
    const x = pos?.x ?? r.pos_x, y = pos?.y ?? r.pos_y, z = pos?.z ?? r.pos_z
    const packet = timestamp(r.packet_id) ? r.packet_id : undefined
    let pose: Reset | undefined
    if (timestamp(id) && timestamp(t) && this.resets.size) {
      const owner = this.owners.get(id), resets = owner && this.resets.get(owner)
      if (owner && resets) {
        while (resets.length && resets[0].t <= t) {
          const next = resets[0]
          if (t === next.t) {
            // Valplay removes packet order, so the tied move may still belong to the previous life.
            if (packet === undefined || next.packet === undefined) {
              this.diag.unorderedResetSamples++
              return 0
            }
            if (packet < next.packet) return 0
          }
          pose = resets.shift()
        }
        if (!resets.length) this.resets.delete(owner)
      }
    }
    if (!timestamp(id) || !id || !timestamp(t) || !spatial(x) || !spatial(y) || !spatial(z) || !spatial(r.yaw) || !spatial(r.pitch)) {
      this.diag.skippedMovement++
      this.diag.nonFinite += [t, x, y, z, r.yaw, r.pitch].filter(n => typeof n === 'number' && !Number.isFinite(n)).length
      return 0
    }
    if (Math.abs(x + 50000) <= 2000 && Math.abs(z + 49900) <= 2000) {
      this.diag.parked++
      return 0
    }
    if (pose && pose.body === id && pose.t < t && t - pose.t <= 480) {
      const { end, closePacket } = pose.life
      const active = end === undefined || t < end || t === end && packet !== undefined && closePacket !== undefined && packet < closePacket
      if (active && (Math.abs(pose.at[0] + 50000) > 2000 || Math.abs(pose.at[2] + 49900) > 2000)) {
        this.queue(id, pose.t, ...pose.at, pose.yaw, 0)
        pose.projected = true
      }
    }
    return this.queue(id, t, x, y, z, r.yaw, r.pitch)
  }

  private queue(id: number, t: number, x: number, y: number, z: number, yaw: number, pitch: number) {
    const key = this.owners.get(id) ?? -id, prior = this.pending.get(key)
    if (prior && prior.id === id && t < prior.t) {
      this.diag.skippedMovement++
      return 0
    }
    if (prior?.t === t) this.diag.duplicateTimes++
    else if (prior) this.add(prior)
    if (!this.tracks.has(id)) this.tracks.set(id, [])
    this.pending.set(key, { id, t, x, y, z, yaw, pitch })
    return t
  }

  flush() {
    for (const sample of this.pending.values()) this.add(sample)
    this.pending.clear()
    for (const [id, rows] of this.tracks) if (!rows.length) this.tracks.delete(id)
  }

  private add({ id, t, x, y, z, yaw, pitch }: Tail) {
    const samples = this.tracks.get(id)!, last = samples.length - STRIDE
    if (last >= 0 && t <= samples[last]) {
      this.diag.skippedMovement++
      return
    }
    const owner = this.owners.get(id), previous = owner && this.lastBody.get(owner)
    const changed = previous && previous !== id
    if (owner && previous !== id) {
      if (previous) this.pinned.set(previous, this.tracks.get(previous)!.at(-STRIDE)!)
      this.lastBody.set(owner, id)
    }
    if (last >= 0) {
      const prev = samples[last]
      if (changed || t - prev > 1000 || Math.hypot(x - samples[last + 1], y - samples[last + 2], z - samples[last + 3]) >= 500 ||
          this.boundaries[sampleAfter(this.boundaries, prev, 1)] <= t) {
        this.pinned.set(id, t)
      } else if (last >= STRIDE && this.pinned.get(id) !== prev &&
          Math.floor(prev * 12 / 1000) === Math.floor(samples[last - STRIDE] * 12 / 1000)) samples.length = last
    }
    samples.push(t, x, y, z, yaw, pitch)
  }
}

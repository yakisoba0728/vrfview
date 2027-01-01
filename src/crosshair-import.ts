import { playerCrosshair } from './crosshair.js'
import { record, timestamp } from './model.js'
import type { Bundle, Player } from './model.js'

/** Reduce optional settings to allowlisted data inside the import worker.
 * A producer slot is deliberately never treated as a roster id without an explicit mapping. */
export function importCrosshairs(bundle: Bundle) {
  const players = new Map<number, Player>(), slots = new Map<number, Player | null>()
  for (const player of bundle.players) {
    players.set(player.id, player)
    const slot = player.player_slot
    if (timestamp(slot)) slots.set(slot, slots.has(slot) ? null : player)
    const profile = playerCrosshair(player)
    delete player.crosshair
    delete player.share_code
    delete player.crosshairUpdates
    if (profile) player.crosshairUpdates = [{ t: 0, ...profile }]
  }
  const review: unknown = bundle.review
  if (!record(review) || review.revision !== 1) return
  const source = review.crosshairs ?? review.crosshair
  const rows = record(source) ? source.updates : source
  if (!Array.isArray(rows) || rows.length > 10000) return
  for (const item of rows) {
    if (!record(item)) continue
    const id = item.p ?? item.id
    const player = timestamp(id) ? players.get(id) : id === undefined && timestamp(item.player_slot) && slots.get(item.player_slot)
    const t = item.t ?? item.time_ms ?? 0
    if (!player || !timestamp(t) || t > bundle.rounds.at(-1)!.end) continue
    const profile = playerCrosshair({ crosshair: item.crosshair ?? item.settings ?? item, share_code: item.share_code })
    if (profile) (player.crosshairUpdates ??= []).push({ t, ...profile })
  }
  for (const p of players.values()) p.crosshairUpdates?.sort((a, b) => a.t - b.t)
}

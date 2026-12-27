import type { Bundle, State } from './model.js'
import type { Lives } from './lives.js'
import { inRound, lastAt, upperBound } from './time.js'
import type { Moment } from './time.js'

type Reset = Moment & { respawn: boolean, economy: boolean }
type Vital = State & { temporaryAt?: number }
const emptyHands = { weapon: undefined, equippedSlot: undefined, magazineAmmo: undefined,
  reserveAmmo: undefined, reloading: undefined }

class VitalHistory {
  private changes: Vital[] = []

  constructor(rows: State[], resets: Reset[], private cuts: Moment[], private losses: Moment[]) {
    let cursor = 0, index = 0, healthAt = -1, overhealAt = -1
    while (cursor < rows.length || index < resets.length) {
      const row = rows[cursor]
      let prior = this.changes.at(-1)
      // A reset precedes writes in the same tick, even when no later state is available.
      if (index < resets.length && (!row || resets[index].t <= row.t)) {
        const { t, respawn, economy } = resets[index++]
        if (!prior) continue
        prior = { ...prior, t, hp: undefined, overheal: undefined, temporary: undefined, temporaryAt: undefined }
        if (respawn) prior = { ...prior, ...emptyHands, armor: undefined, armorType: undefined, regenPool: undefined }
        if (economy) prior = { ...prior, credits: undefined, ult: undefined, ultReady: undefined }
        this.changes.push(prior)
        continue
      }
      if (prior && row.armorType !== undefined) prior = { ...prior, armor: undefined, regenPool: undefined }
      if (prior && (row.weapon !== undefined || row.equippedSlot !== undefined)) {
        prior = { ...prior, ...emptyHands }
      }
      if (prior && row.ult !== undefined && prior.ult !== row.ult) prior = { ...prior, ultReady: undefined }
      const next = { ...prior, ...row }
      if (!next.weapon && (row.magazineAmmo != null || row.reserveAmmo != null || row.reloading != null)) {
        next.magazineAmmo = next.reserveAmmo = next.reloading = undefined
      }
      if (row.hp !== undefined) healthAt = row.t
      if (row.overheal !== undefined) overhealAt = row.t
      if (row.temporary) {
        next.temporaryAt = row.t
        if (healthAt !== row.t) next.hp = undefined
        if (overhealAt !== row.t) next.overheal = undefined
      } else if (row.temporary === null || (next.temporary === 'down' && row.hp !== undefined && row.hp > 0 && row.t > next.temporaryAt!)) {
        if (row.temporary === null && next.hp === 0) next.hp = undefined
        next.temporary = undefined
        next.temporaryAt = undefined
      }
      this.changes.push(next)
      cursor++
    }
  }

  at(t: number) {
    const result = lastAt(this.changes, t)
    if (result?.temporary === 'instant' && t - result.temporaryAt! >= 1200) return { ...result, temporary: undefined }
    return result
  }

  motionBounds(t: number, start: number, end: number) {
    const index = upperBound(this.cuts, t)
    const previous = this.cuts[index - 1], next = this.cuts[index]
    const death = this.losses[upperBound(this.losses, Math.ceil(t) - 1)]
    return [Math.max(start, previous?.t ?? start), Math.min(end, next?.t ?? end, death ? death.t + 1 : end)]
  }
}

export function indexVitals({ players, states, tracks, rounds }: Bundle, lives: Lives) {
  const rows = new Map(players.map(p => [p.id, [] as State[]]))
  let i = 0
  for (const state of states) {
    const { p, t } = state
    while (i + 1 < rounds.length && rounds[i + 1].start <= t) i++
    if (inRound(rounds, i, t)) rows.get(p)!.push(state)
    else {
      const persistent: State = { p, t }
      for (const key of ['credits', 'ult', 'ultReady', 'assists'] as const) {
        if (state[key] !== undefined) Object.assign(persistent, { [key]: state[key] })
      }
      if (Object.keys(persistent).length > 2) rows.get(p)!.push(persistent)
    }
  }
  return new Map(players.map(({ id }) => {
    const returns = lives.returns.get(id)!
    const track = tracks.find(track => track.p === id)
    const cuts = [...track?.cuts ?? [], ...track?.gaps ?? []].map(t => ({ t }))
    cuts.push(...returns)
    cuts.sort((a, b) => a.t - b.t)
    return [id, new VitalHistory(rows.get(id)!, lives.resets.get(id)!, cuts, lives.losses.get(id)!)]
  }))
}

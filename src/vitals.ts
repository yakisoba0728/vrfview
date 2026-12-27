import type { Bundle, State } from './model.js'
import { inRound, lastAt, roundIndex, upperBound } from './time.js'
import type { Moment } from './time.js'

type Reset = Moment & { respawn: boolean }
const emptyHands = { weapon: undefined, equippedSlot: undefined, magazineAmmo: undefined,
  reserveAmmo: undefined, reloading: undefined }

class VitalHistory {
  private changes: State[] = []

  constructor(rows: State[], resets: Reset[], private cuts: Moment[]) {
    let cursor = 0, index = 0
    while (cursor < rows.length || index < resets.length) {
      const row = rows[cursor]
      let prior = this.changes.at(-1)
      // A reset precedes writes in the same tick, even when no later state is available.
      if (index < resets.length && (!row || resets[index].t <= row.t)) {
        const { t, respawn } = resets[index++]
        if (!prior) continue
        prior = { ...prior, t, hp: undefined, overheal: undefined }
        if (respawn) prior = { ...prior, ...emptyHands, armor: undefined, armorType: undefined, regenPool: undefined }
        this.changes.push(prior)
        continue
      }
      if (prior && row.armorType !== undefined) prior = { ...prior, armor: undefined, regenPool: undefined }
      if (prior && (row.weapon !== undefined || row.equippedSlot !== undefined)) {
        prior = { ...prior, ...emptyHands }
      }
      if (prior && row.ult !== undefined && prior.ult !== row.ult) prior = { ...prior, ultReady: undefined }
      this.changes.push({ ...prior, ...row })
      cursor++
    }
  }

  at(t: number) { return lastAt(this.changes, t) }

  motionBounds(t: number, start: number, end: number) {
    const index = upperBound(this.cuts, t)
    const previous = this.cuts[index - 1], next = this.cuts[index]
    return [Math.max(start, previous?.t ?? start), Math.min(end, next?.t ?? end)]
  }
}

export function indexVitals({ players, rounds, states, events, tracks }: Bundle) {
  const rows = new Map(players.map(p => [p.id, [] as State[]]))
  const revivals = new Map(players.map(p => [p.id, [] as Moment[]]))
  const deaths = new Map(players.map(p => [p.id, new Set<number>()]))
  for (const state of states) rows.get(state.p)!.push(state)
  for (const e of events) {
    if (e.kind !== 'kill' && e.kind !== 'revive') continue
    const i = roundIndex(rounds, e.t)
    if (!inRound(rounds, i, e.t)) continue
    if (e.kind === 'kill' && e.target) deaths.get(e.target)!.add(i)
    if (e.kind === 'revive' && e.p) {
      deaths.get(e.p)!.delete(i)
      revivals.get(e.p)!.push(e)
    }
  }
  return new Map(players.map(({ id }) => {
    const returns = revivals.get(id)!
    const resets: Reset[] = rounds.slice(1).map((r, i) => ({ t: r.start, respawn: deaths.get(id)!.has(i) }))
    resets.push(...returns.map(({ t }) => ({ t, respawn: true })))
    resets.sort((a, b) => a.t - b.t)
    const cuts = tracks.find(track => track.p === id)?.cuts?.map(t => ({ t })) ?? []
    cuts.push(...returns)
    cuts.sort((a, b) => a.t - b.t)
    return [id, new VitalHistory(rows.get(id)!, resets, cuts)]
  }))
}

import { headshot } from './descriptions.js'
import type { ReplayEvent } from './model.js'
import type { Frame, PlayerFrame, Replay } from './playback.js'
import { scoreOnly } from './rounds.js'
import { lethalContacts } from './tactics.js'
import { lastAt } from './time.js'

const initial = { t: 0, damage: 0, hits: 0, headHits: 0, headKills: 0, first: 0, plants: 0, defuses: 0, assists: 0 }
type Totals = typeof initial
const percent = (n: number, d: number) => d ? Math.round(n * 1000 / d) / 10 : undefined

/** Lazy, immutable prefix histories. Each seek needs one binary search per player. */
export class ScoreIndex {
  private history = new Map<number, Totals[]>()
  private rounds: number[] = []
  private recorded: boolean

  constructor(replay: Replay) {
    const { data } = replay
    this.recorded = data.provenance.layers.damage === 'present' || data.provenance.layers.damage === 'empty'
    const teams = new Map(data.players.map(p => [p.id, p.team]))
    const change = (id: number, t: number) => {
      const rows = this.history.get(id) ?? []
      if (!rows.length) this.history.set(id, rows)
      if (rows.at(-1)?.t !== t) rows.push({ ...(rows.at(-1) ?? initial), t })
      return rows.at(-1)!
    }
    let count = 0
    for (const [index, events] of replay.events.entries()) {
      const round = data.rounds[index]
      if (!scoreOnly(round)) count++
      this.rounds.push(count)
      const linked = lethalContacts(events, round)
      const delayedHeads = new Map<ReplayEvent, number>()
      let planted = false, defused = false
      for (const e of events) {
        if (e.estimate) continue
        if (e.kind === 'defuse' && !defused) {
          defused = true
          // Reuse the Spike index's unique completed-attempt attribution.
          const operator = e.p ?? replay.frame(e.t).spike?.defuser
          if (operator) change(operator, e.t).defuses++
        }
        const killer = delayedHeads.get(e)
        if (killer) change(killer, e.t).headKills++
        if (!e.p) continue
        if (e.kind === 'kill' && replay.lives.credited.has(e)) {
          const row = change(e.p, e.t)
          const hit = linked.get(e)
          if (headshot(e)) row.headKills++
          else if (headshot(e) === undefined && hit && headshot(hit)) {
            // A linked damage packet can lag the kill. Never reveal it before its clock.
            if (hit.t <= e.t) row.headKills++
            else delayedHeads.set(hit, e.p)
          }
          if (replay.analysis[index].kills.get(e)?.first) row.first++
          for (const id of new Set(e.assists?.map(a => a.p))) {
            if (id !== e.p && id !== e.target) change(id, e.t).assists++
          }
        } else if (e.kind === 'plant' && !planted) {
          planted = true
          change(e.p, e.t).plants++
        } else if (e.kind === 'damage' && e.target && teams.get(e.p) && teams.get(e.target) &&
            teams.get(e.p) !== teams.get(e.target) && e.t >= (round.live ?? round.start)) {
          const amount = e.taken ?? e.amount
          if (amount !== undefined && amount <= 0) continue
          const row = change(e.p, e.t)
          row.damage += amount ?? 0
          const head = headshot(e)
          if (head !== undefined) {
            row.hits++
            if (head) row.headHits++
          }
        }
      }
    }
  }

  at(frame: Frame, player: PlayerFrame) {
    const row = lastAt(this.history.get(player.id) ?? [], frame.t) ?? initial
    const rounds = this.rounds[frame.index]
    return { ...row, kills: player.kills, deaths: player.deaths, assists: player.assists ?? row.assists,
      adr: rounds && (this.recorded || row.damage) ? Math.round(row.damage / rounds) : undefined,
      valorant: percent(row.headHits, row.hits), cs2: percent(row.headKills, player.kills) }
  }
}

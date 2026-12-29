/** Current shop prices give replacement values, including items carried into this round. */
import { findGear, findWeapon } from './catalog.js'
import type { AssetRecord } from './catalog.js'
import type { Bundle, Loadout, State, Team } from './model.js'
import { roundInfo, scoreOnly } from './rounds.js'
import { inRound } from './time.js'

export type Buy = 'pistol' | 'eco' | 'half' | 'full'
export type TeamBuy = { total: number, buy?: Buy, basis: 'inventory' | 'equipped' }
export type Economy = Partial<Record<Team, TeamBuy>>

const primary = new Set(['Rifle', 'Heavy', 'Shotgun', 'SMG', 'Sniper'].map(c => 'EEquippableCategory::' + c))
const sidearm = 'EEquippableCategory::Sidearm'
const price = (item?: AssetRecord) => item?.shopData?.cost

/** In older files, an equipped knife or ability leaves the firearm unknown. */
function equipped(changes: Map<number, State>, weapons: AssetRecord[]) {
  const items: Loadout[] = []
  for (const { p, weapon, armorType, armor } of changes.values()) {
    if (!weapon || armorType === undefined || armorType === null && armor !== 0) continue
    const category = findWeapon(weapons, weapon)?.category
    if (!category || category !== sidearm && !primary.has(category)) continue
    items.push({ p, primary: category === sidearm ? null : weapon,
      sidearm: category === sidearm ? weapon : null, armorType })
  }
  return items
}

export function matchEconomy(data: Bundle, weapons: AssetRecord[], gear: AssetRecord[], info = roundInfo(data.rounds)): Economy[] {
  const teams = (['Red', 'Blue'] as const).map(team =>
    ({ team, members: data.players.filter(p => p.team === team).map(p => p.id) }))
  const inventory = data.rounds.some(r => r.loadouts !== undefined) || data.provenance?.layers?.loadouts !== undefined
  const rifle = price(findWeapon(weapons, 'Vandal')), light = price(findGear(gear, 'Light'))
  const benchmark = rifle !== undefined && light !== undefined ? rifle + light : undefined
  const cost = (name: string | null, main: boolean) => {
    if (name === null) return 0
    const item = findWeapon(weapons, name)
    return item?.category && (main ? primary.has(item.category) : item.category === sidearm) ? price(item) : undefined
  }

  function value(members: number[], slots: Map<number, Loadout>, opener: boolean): TeamBuy | undefined {
    let total = 0, core = 0, mains = 0, backups = 0, shields = 0
    for (const id of members) {
      const row = slots.get(id)
      if (!row) return
      const main = cost(row.primary, true), backup = cost(row.sidearm, false)
      const armor = row.armorType ? price(findGear(gear, row.armorType)) : 0
      if (main === undefined || backup === undefined || armor === undefined) return
      if (row.primary) mains++
      if (row.sidearm) backups++
      if (row.armorType) shields++
      core += main + armor
      total += main + backup + armor
    }
    if (!Number.isSafeInteger(total) || !mains && !backups) return
    let buy: Buy | undefined
    if (!mains) buy = opener ? 'pistol' : 'eco'
    else if (mains < members.length || shields < members.length) buy = 'half'
    else if (benchmark !== undefined) buy = core >= benchmark * members.length ? 'full' : 'half'
    return { total, buy, basis: inventory ? 'inventory' : 'equipped' }
  }

  const known = data.players.every(p => p.team) && data.provenance?.roster !== 'actors' &&
    !['partial', 'unavailable'].includes(data.provenance?.layers?.players)
  let cursor = 0
  return data.rounds.map((r, i) => {
    const result: Economy = {}
    if (!known || scoreOnly(r) || r.live === undefined || !inRound(data.rounds, i, r.live) || !weapons.length) return result
    const changes = new Map<number, State>()
    if (!inventory) {
      while (cursor < data.states.length && data.states[cursor].t <= r.live) {
        const s = data.states[cursor++]
        if (s.t >= r.start) changes.set(s.p, { ...changes.get(s.p), ...s })
      }
    }
    const items = inventory ? r.loadouts ?? [] : equipped(changes, weapons)
    const slots = new Map(items.map(item => [item.p, item]))
    for (const { team, members } of teams) {
      const buy = value(members, slots, info[i].opener)
      if (buy) result[team] = buy
    }
    return result
  })
}

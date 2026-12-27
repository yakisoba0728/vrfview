import classes from './classes.js'
import type { ActorHistory } from './interchange-actors.js'
import { actorName, agentCode, weapon } from './interchange.js'
import type { Resolve, Row, Update } from './interchange.js'
import { finite, timestamp } from './model.js'
import type { ArmorType, Loadout, Round, State } from './model.js'
import { lastAt } from './time.js'

type Slots = Partial<Record<typeof classes.slots[number][0], number>>
type Ammo = Pick<State, 'magazineAmmo' | 'reserveAmmo' | 'reloading'>
type Shopping = { t: number, touched?: number, loadout?: Omit<Loadout, 'p'> }
type Inventory = { slots: Slots, contents: Map<number, number>, history: Shopping[] }
const hotkeys = { C: 3, Q: 4, E: 5, X: 9 } as const
const sidearms = new Set(['Classic', 'Frenzy', 'Shorty', 'Ghost', 'Compact Pistol', 'Sheriff'])

function armor(path?: string) {
  return actorName(path).match(/^(Heavy|Light|Plasma)ArmorItem/)?.[1] as ArmorType | undefined
}

function held(path?: string) {
  const leaf = actorName(path)
  return leaf === 'Equippable_Unarmed' ? 'Unarmed' : leaf === 'Bomb_Defuser' ? 'Defuser' : weapon(path)
}

export class Gear {
  private inventories = new Map<number, Inventory>()
  private current = new Map<number, number>()
  private owners = new Map<number, number>()
  private amounts = new Map<number, Ammo>()
  private shields = new Map<number, number>()
  private pools = new Map<number, number>()
  private balances = new Map<number, { t: number, life: number | null }>()
  private pending: { item: number, changes: Update['changes'] }[] = []

  constructor(private actors: ActorHistory, private updates: Update[]) {}

  private inventory(body: number) {
    let entry = this.inventories.get(body)
    if (!entry) this.inventories.set(body, entry = { slots: {}, contents: new Map(), history: [] })
    return entry
  }

  private loadout({ slots, contents }: Inventory): Shopping['loadout'] {
    const { primary, sidearm, armorType } = slots
    if (!primary || !sidearm || !armorType || new Set([primary, sidearm, armorType]).size < 3) return
    const gun = (slot: number, pistol: boolean) => {
      const item = contents.get(slot)
      if (item === 0) return null
      const path = this.actors.path(item), name = weapon(path)
      return path?.includes('/Equippables/Guns/') && name && sidearms.has(name) === pistol ? name : undefined
    }
    const item = contents.get(armorType), shield = item === 0 ? null : armor(this.actors.path(item))
    const main = gun(primary, false), backup = gun(sidearm, true)
    if (main !== undefined && backup !== undefined && shield !== undefined) {
      return { primary: main, sidearm: backup, armorType: shield }
    }
    return
  }

  purchases(rounds: Round[], resolve: Resolve) {
    if (!this.inventories.size) return
    for (const round of rounds) {
      if (round.live === undefined) continue
      const candidates = new Map<number, Loadout | undefined>()
      for (const [body, inv] of this.inventories) {
        const p = resolve(body), sample = lastAt(inv.history, round.live)
        if (!p || !sample || (sample.touched ?? -1) < round.start) continue
        candidates.set(p, !candidates.has(p) && sample.loadout ? { p, ...sample.loadout } : undefined)
      }
      if (candidates.size) round.loadouts = [...candidates.values()].filter((v): v is Loadout => !!v)
    }
  }

  finalize() {
    // Valplay can introduce the held item's class after the handoff.
    for (const { item, changes } of this.pending) changes.weapon = held(this.actors.itemPath(item, changes.t)) ?? null
  }

  slot(t: number, body: number, row: Row, value: unknown) {
    const handle = row.handle, group = row.group_path
    if (!timestamp(handle)) return
    const binding = classes.slots[handle], slot = row.object_net_guid
    const write = group === '/Script/ShooterGame.ItemSlot' && row.field_name === 'Contents' && handle === 0 &&
      timestamp(slot) && slot > 0
    if (!write && !(binding && group === '/Script/ShooterGame.AresInventory' && row.field_name === 'ItemSlots')) return
    const inv = this.inventory(body), { slots, contents, history } = inv
    const valid = row.compatible_checksum === (write ? 914122246 : binding[1]) && timestamp(value)
    const before = slots.armorType ? contents.get(slots.armorType) : undefined
    const bound = Object.hasOwn(slots, 'armorType')
    if (write) {
      if (valid) contents.set(slot, value)
      else contents.delete(slot)
    } else slots[binding[0]] = valid ? value : undefined
    history.push({ t, touched: write && valid ? t : history.at(-1)?.touched, loadout: this.loadout(inv) })
    if (write ? slots.armorType !== slot : binding[0] !== 'armorType') return
    const item = slots.armorType ? contents.get(slots.armorType) : undefined
    if (bound && before === item) return
    if (before && this.shields.get(before) === body) {
      this.shields.delete(before)
      this.balances.delete(before)
    }
    if (item) {
      const prior = this.shields.get(item)
      if (prior && prior !== body) {
        const old = this.inventory(prior)
        old.contents.delete(old.slots.armorType!)
        old.history.push({ t, touched: old.history.at(-1)?.touched })
        this.balances.delete(item)
        this.updates.push({ pawn: prior, changes: { t, armorType: null, armor: null } })
      }
      this.shields.set(item, body)
    }
    const balance = item ? this.balances.get(item) : undefined
    const changes: Update['changes'] = { t, armorType: armor(this.actors.path(item)) ?? null,
      armor: item === 0 ? 0 : balance?.t === t ? balance.life : null }
    if (item && changes.armorType === 'Plasma' && this.pools.has(item)) changes.regenPool = this.pools.get(item)
    this.updates.push({ pawn: body, changes })
  }

  pool(t: number, item: number, v: unknown) {
    if (armor(this.actors.path(item)) !== 'Plasma' || !finite(v) || v < 0) return
    this.pools.set(item, v)
    const pawn = this.shields.get(item)
    if (pawn) this.updates.push({ pawn, changes: { t, regenPool: v } })
  }

  balance(t: number, item: number, component: number, payload: Row) {
    const section = this.actors.registry.get(component)
    if (section?.path !== 'AttachedDamageSection' || section.outer !== item || payload.bNewAlive !== true ||
        !armor(this.actors.path(item))) return
    const life = finite(payload.NewLife) ? payload.NewLife : null, prior = this.balances.get(item)
    if (life === null && prior?.t === t && prior.life === 0) return
    this.balances.set(item, { t, life })
    const pawn = this.shields.get(item)
    if (pawn) this.updates.push({ pawn, changes: { t, armor: life } })
  }

  life(t: number, body: number, payload: Row) {
    for (const [k, id] of Object.entries(payload)) {
      if (!k.endsWith('.ChangedComponent') || !timestamp(id)) continue
      const v = payload[k.slice(0, -'ChangedComponent'.length) + 'LifeResult']
      if (!finite(v)) continue
      const component = this.actors.registry.get(id)
      if (!component) continue
      const { path, outer } = component
      if (path !== 'AttachedDamageSection' && outer && outer !== body) continue
      let key: 'armor' | 'overheal' | 'hp'
      if (path === 'HealthDamageSection') key = 'hp'
      else if (path === 'OverhealDamageSection' || path === 'DamageSection_Vampire_Q_BloodArmor') key = 'overheal'
      else if (path === 'AttachedDamageSection' && armor(this.actors.path(outer))) {
        const inv = this.inventories.get(body)
        if (inv && Object.hasOwn(inv.slots, 'armorType') && (!inv.slots.armorType || inv.contents.get(inv.slots.armorType) !== outer)) continue
        if (outer) this.balances.set(outer, { t, life: v })
        key = 'armor'
      } else continue
      this.updates.push({ pawn: body, changes: { t, [key]: v } })
    }
  }

  equip(t: number, body: number, item: number, legacy: boolean) {
    if (legacy && this.current.has(body)) return
    if (!legacy) this.current.set(body, item)
    const path = this.actors.itemPath(item, t)
    const changes: Update['changes'] = { t, weapon: held(path) ?? null }
    if (item && !path) this.pending.push({ item, changes })
    const inv = this.inventories.get(body), agent = agentCode(path)
    if (item && inv && agent && agent === agentCode(this.actors.path(body))) {
      const matches = (Object.keys(hotkeys) as (keyof typeof hotkeys)[]).filter(k =>
        inv.slots[k] && inv.contents.get(inv.slots[k]!) === item)
      if (matches.length === 1) changes.equippedSlot = hotkeys[matches[0]]
    }
    if (!legacy && this.owners.get(item) === body) Object.assign(changes, this.amounts.get(item))
    this.updates.push({ pawn: body, changes })
  }

  owner(t: number, item: number, body: number) {
    const prior = this.owners.get(item)
    if (body === prior) return
    this.owners.set(item, body)
    const ammo = this.amounts.get(item)
    if (!ammo) return
    if (prior && this.current.get(prior) === item) {
      this.updates.push({ pawn: prior, changes: { t, magazineAmmo: null, reserveAmmo: null, reloading: null } })
    }
    if (body && this.current.get(body) === item) this.updates.push({ pawn: body, changes: { t, ...ammo } })
  }

  ammo(t: number, item: number, row: Row, v: unknown, diag: Record<string, number>) {
    const id = row.object_net_guid
    if (!timestamp(id)) return
    const component = this.actors.registry.get(id)
    const amount = row.field_name === 'AuthResourceAmount'
    if (!component || !(amount ? ['MagazineAmmo', 'ReserveAmmo'] : ['EquippableStateMachine']).includes(component.path)) return
    const layout = '/Script/ShooterGame.' + (amount ? 'AmmoComponent' : 'EquippableStateMachineComponent')
    const expected = amount ? classes.checksums.AuthResourceAmount : classes.checksums.CurrentState
    if (component.outer !== item || row.group_path && row.group_path !== layout ||
        (row.compatible_checksum == null ? row.group_path || !weapon(this.actors.itemPath(item, t)) : row.compatible_checksum !== expected)) {
      diag.unverifiedFieldLayout++
      return
    }
    const ammo = this.amounts.get(item) ?? {}
    if (amount) {
      ammo[component.path === 'MagazineAmmo' ? 'magazineAmmo' : 'reserveAmmo'] = timestamp(v) ? v : null
    } else {
      const state = timestamp(v) && this.actors.registry.get(v)?.path
      const active = state === 'ReloadState' || state === 'ReloadStateEmpty'
      if (!active && ammo.reloading === undefined) return
      const reloading = state ? active : null
      if (ammo.reloading === reloading) return
      ammo.reloading = reloading
    }
    this.amounts.set(item, ammo)
    const body = this.owners.get(item)
    if (body && this.current.get(body) === item) this.updates.push({ pawn: body, changes: { t, ...ammo } })
  }
}

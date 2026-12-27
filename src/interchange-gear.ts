import classes from './classes.js'
import type { ActorHistory, Mark } from './interchange-actors.js'
import { actorName, agentCode, weapon } from './interchange.js'
import type { Resolve, Row, Update } from './interchange.js'
import { finite, timestamp } from './model.js'
import type { ArmorType, Loadout, Player, ReplayEvent, Round, State } from './model.js'
import { indexLives } from './lives.js'
import { inRound } from './time.js'

type Slots = Partial<Record<typeof classes.slots[number][0], number>>
type Ammo = Pick<State, 'magazineAmmo' | 'reserveAmmo' | 'reloading'>
type Inventory = { slots: Slots, contents: Map<number, number>, touched?: number, shield?: number, suspended?: boolean }
const sidearms = new Set(classes.sidearms)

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
  private sections = new Map<number, number | null>()
  private pools = new Map<number, number>()
  private balances = new Map<number, { t: number, section: number, body?: number, life: number | null }>()
  private writes: { t: number, run: () => void }[] = []
  private bodies = new Map<number, number>()
  private resolve!: Resolve

  constructor(private actors: ActorHistory, private updates: Update[], private diagnostics: Record<string, number>) {}

  private inventory(body: number) {
    let entry = this.inventories.get(body)
    if (!entry) this.inventories.set(body, entry = { slots: {}, contents: new Map() })
    return entry
  }

  private loadout({ slots, contents }: Inventory, t: number): Omit<Loadout, 'p'> | undefined {
    const { primary, sidearm, armorType } = slots
    if (!primary || !sidearm || !armorType || new Set([primary, sidearm, armorType]).size < 3) return
    const gun = (slot: number, pistol: boolean) => {
      const item = contents.get(slot)
      if (item === 0) return null
      const path = this.actors.itemPath(item, t), name = weapon(path)
      return path?.includes('/Equippables/Guns/') && name && sidearms.has(name) === pistol ? name : undefined
    }
    const item = contents.get(armorType), shield = item === 0 ? null : armor(this.actors.itemPath(item, t))
    const main = gun(primary, false), backup = gun(sidearm, true)
    if (main !== undefined && backup !== undefined && shield !== undefined) {
      return { primary: main, sidearm: backup, armorType: shield }
    }
    return
  }

  record(t: number, run: () => void) {
    this.writes.push({ t, run })
  }

  private detach(body: number, inv: Inventory) {
    if (inv.shield && this.shields.get(inv.shield) === body) {
      this.shields.delete(inv.shield)
      this.balances.delete(inv.shield)
    }
    inv.shield = inv.suspended = undefined
  }

  private clear(body: number, revival?: number) {
    if (this.current.has(body)) this.current.set(body, 0)
    const inv = this.inventories.get(body)
    if (!inv) return
    const item = inv.shield
    if (item && revival !== undefined && this.actors.life(item, revival)) {
      inv.suspended = true
      this.pools.delete(item)
      this.balances.delete(item)
    } else this.detach(body, inv)
    inv.contents.clear()
    inv.touched = undefined
  }

  activate(t: number, body: number) {
    const p = this.resolve(body)
    if (!p) return
    const prior = this.bodies.get(p)
    if (prior && prior !== body) {
      this.clear(prior)
      this.updates.push({ pawn: body, changes: { t, weapon: null, armorType: null, armor: null } })
    }
    this.bodies.set(p, body)
  }

  finalize(rounds: Round[], players: Player[], events: ReplayEvent[], resolve: Resolve) {
    this.resolve = resolve
    for (const [id, { path, outer }] of this.actors.registry) {
      if (outer && path === 'AttachedDamageSection') this.sections.set(outer, this.sections.has(outer) ? null : id)
    }
    const states: State[] = []
    for (const { state, changes } of this.updates) if (changes.credits !== undefined) {
      const p = resolve(undefined, state)
      if (p) states.push({ ...changes, p })
    }
    const { resets } = indexLives({ players, rounds, events, states })
    const writes: typeof this.writes = []
    for (const { id, path, end } of this.actors.closures()) if (armor(path) && end <= rounds.at(-1)!.end) {
      writes.push({ t: end, run: () => {
        const body = this.shields.get(id)
        if (body) this.assign(end, body, this.inventory(body).slots.armorType!)
        this.pools.delete(id)
        this.balances.delete(id)
      } })
    }
    for (const [p, points] of resets) for (const { t, respawn, revival } of points) {
      if (respawn) writes.push({ t, run: () => {
        for (const body of this.inventories.keys()) if (resolve(body) === p) this.clear(body, revival ? t : undefined)
        const active = this.bodies.get(p)
        if (active && !this.inventories.has(active)) this.clear(active)
      } })
    }
    const ordered = writes.concat(this.writes).sort((a, b) => a.t - b.t)
    let i = 0
    const consume = (until: number) => {
      while (i < ordered.length && ordered[i].t <= until) ordered[i++].run()
    }
    for (const [index, round] of rounds.entries()) {
      if (round.live === undefined || !inRound(rounds, index, round.live)) continue
      consume(round.live)
      const candidates = new Map<number, Loadout | undefined>()
      for (const [body, inv] of this.inventories) {
        const p = resolve(body)
        if (!p || (inv.touched ?? -1) < round.start) continue
        const loadout = this.loadout(inv, round.live)
        candidates.set(p, !candidates.has(p) && loadout ? { p, ...loadout } : undefined)
      }
      if (candidates.size) round.loadouts = [...candidates.values()].filter((v): v is Loadout => !!v)
    }
    consume(Infinity)
    this.writes.length = 0
  }

  slot(t: number, body: number, row: Row, value: unknown) {
    const handle = row.handle, group = row.group_path
    if (!timestamp(handle)) return
    const binding = classes.slots[handle], slot = row.object_net_guid
    const write = group === '/Script/ShooterGame.ItemSlot' && row.field_name === 'Contents' && handle === 0 &&
      timestamp(slot) && slot > 0
    if (!write && !(binding && group === '/Script/ShooterGame.AresInventory' && row.field_name === 'ItemSlots')) return
    const valid = row.compatible_checksum === (write ? 914122246 : binding[1]) && timestamp(value)
    this.record(t, () => this.assign(t, body, write ? slot : binding[0], valid ? value : undefined))
  }

  private assign(t: number, body: number, key: number | keyof Slots, value?: number) {
    const inv = this.inventory(body), { slots, contents } = inv
    const bound = Object.hasOwn(slots, 'armorType')
    if (typeof key === 'number') {
      if (value === undefined) contents.delete(key)
      else {
        contents.set(key, value)
        inv.touched = t
      }
      if (slots.armorType !== key) return
    } else {
      if (Object.hasOwn(slots, key) && slots[key] === value) return
      slots[key] = value
      if (key !== 'armorType') return
    }
    const item = slots.armorType ? contents.get(slots.armorType) : undefined
    if (bound && !inv.suspended && inv.shield === item) return
    if (inv.shield !== item) this.detach(body, inv)
    inv.suspended = false
    inv.shield = item
    if (item) {
      const prior = this.shields.get(item)
      if (prior && prior !== body) {
        const old = this.inventory(prior)
        old.contents.delete(old.slots.armorType!)
        this.detach(prior, old)
        this.updates.push({ pawn: prior, changes: { t, armorType: null, armor: null } })
      }
      this.shields.set(item, body)
    }
    const balance = item ? this.balances.get(item) : undefined
    const changes: Update['changes'] = { t, armorType: armor(this.actors.itemPath(item, t)) ?? null,
      armor: item === 0 ? 0 : balance?.t === t && (!balance.body || balance.body === body) ? balance.life : null }
    if (item && changes.armorType === 'Plasma' && this.pools.has(item)) changes.regenPool = this.pools.get(item)
    this.updates.push({ pawn: body, changes })
  }

  pool(t: number, item: number, v: unknown) {
    if (armor(this.actors.itemPath(item, t)) !== 'Plasma') return
    if (!this.sections.get(item)) { this.diagnostics.missingArmorSection++; return }
    if (!finite(v) || v < 0) { this.diagnostics.invalidShield++; return }
    this.pools.set(item, v)
    const pawn = this.shields.get(item)
    if (pawn && !this.inventory(pawn).suspended) this.updates.push({ pawn, changes: { t, regenPool: v } })
  }

  reading(t: number, id: number, component: number, name: string, payload: Row, packet?: unknown) {
    const mark = this.actors.mark(packet)
    this.record(t, () => name === 'MulticastNotifySetLife' ?
      this.balance(t, id, component, payload, mark) : this.life(t, id, payload, mark))
  }

  private balance(t: number, item: number, component: number, payload: Row, mark: Mark) {
    if (payload.bNewAlive !== true || !armor(this.actors.itemPath(item, t))) return
    if (this.sections.get(item) !== component) { this.diagnostics.missingArmorSection++; return }
    this.measured(t, item, component, finite(payload.NewLife) ? payload.NewLife : null, mark)
  }

  private measured(t: number, item: number, section: number, life: number | null, mark: Mark, body?: number) {
    if (this.actors.life(item, t, mark.packet) !== this.actors.life(item, t)) return
    const owner = this.shields.get(item), pawn = body ?? owner
    if (body && owner && body !== owner) return
    const prior = this.balances.get(item)
    if (life === null && prior?.t === t && prior.section === section && prior.life === 0 &&
        (!pawn || !prior.body || pawn === prior.body)) return
    const inv = pawn ? this.inventories.get(pawn) : undefined
    if (inv?.shield && inv.shield !== item) return
    const changes: Update['changes'] = { t, armor: life }
    if (pawn && inv?.suspended) {
      if (life === null || !this.actors.attached(item, t, pawn, body !== undefined, mark)) return
      inv.suspended = false
      changes.armorType = armor(this.actors.path(item, t))
      if (changes.armorType === 'Plasma' && this.pools.has(item)) changes.regenPool = this.pools.get(item)
    }
    this.balances.set(item, { t, life, body: pawn, section })
    if (!pawn || inv && Object.hasOwn(inv.slots, 'armorType') && inv.shield !== item) return
    this.updates.push({ pawn, changes })
  }

  private life(t: number, body: number, payload: Row, mark: Mark) {
    for (const [k, id] of Object.entries(payload)) {
      if (!k.endsWith('.ChangedComponent') || !timestamp(id)) continue
      const v = payload[k.slice(0, -'ChangedComponent'.length) + 'LifeResult']
      if (!finite(v)) continue
      const component = this.actors.registry.get(id)
      if (!component) continue
      const { path, outer } = component
      if (path !== 'AttachedDamageSection' && outer && outer !== body) continue
      let key: 'overheal' | 'hp'
      if (path === 'HealthDamageSection') key = 'hp'
      else if (path === 'OverhealDamageSection' || path === 'DamageSection_Vampire_Q_BloodArmor') key = 'overheal'
      else if (path === 'AttachedDamageSection' && outer && armor(this.actors.itemPath(outer, t))) {
        this.measured(t, outer, id, v, mark, body)
        continue
      } else continue
      this.updates.push({ pawn: body, changes: { t, [key]: v } })
    }
  }

  equip(t: number, body: number, item: number, legacy: boolean) {
    if (legacy && this.current.has(body)) return
    this.activate(t, body)
    if (!legacy) this.current.set(body, item)
    const path = this.actors.itemPath(item, t)
    const changes: Update['changes'] = { t, weapon: held(path) ?? null }
    const inv = this.inventories.get(body), agent = agentCode(path)
    if (item && inv && agent && agent === agentCode(this.actors.itemPath(body, t))) {
      const matches = classes.abilitySlots.filter(([, k]) =>
        inv.slots[k] && inv.contents.get(inv.slots[k]!) === item)
      if (matches.length === 1) changes.equippedSlot = matches[0][0]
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
    this.record(t, () => this.readAmmo(t, item, component.path, v))
  }

  private readAmmo(t: number, item: number, name: string, v: unknown) {
    const ammo = this.amounts.get(item) ?? {}
    if (name !== 'EquippableStateMachine') {
      ammo[name === 'MagazineAmmo' ? 'magazineAmmo' : 'reserveAmmo'] = timestamp(v) ? v : null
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

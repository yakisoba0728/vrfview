import classes from '../classes.js'
import { finite, record } from '../model.js'
import type { ReplayEvent } from '../model.js'
import { byInventory, labelFor } from '../names.js'
import type { AbilitySlot } from '../names.js'
import { check, documentRoot, list, name, numberIn, object, readCalibration } from './read.js'
import type { CalibrationSource } from './read.js'

export type AbilityKind = 'smoke' | 'wall' | 'molly' | 'recon' | 'trap' | 'flash' | 'ult' | 'projectile'
type Slot = AbilitySlot | 'Passive'
type Category = 'projectile' | 'ground' | 'summon' | 'wall' | 'smoke' | 'trap' | 'blind' | null
const fields = ['radiusCm', 'innerRadiusCm', 'widthCm', 'lengthCm', 'heightCm', 'thicknessCm',
  'activeDurationMs', 'windupMs', 'fadeMs'] as const
type Field = typeof fields[number]
type Values = Record<Field, number | null>
type Measurement = { unit: 'cm' | 'ms', value: number }
type Tuning = Measurement & { table: string, key: string }
type Extra = Measurement & { property: string, source: string }

export type AbilityRecord = Values & {
  exactClassPath: string
  agentCode: string
  slot: Slot
  category: Category
  sources: Partial<Record<Field, string>>
  additionalMeasurements: Extra[]
}
export type AbilityHint = { className?: string, kind?: string, actorKind?: string, agent?: string | null, slot?: number | Slot }
export type AbilitySpec = {
  kind: AbilityKind
  radiusM: number
  innerRadiusM: number
  widthM: number
  heightM: number
  lengthM: number
  thicknessM: number
  durationMs: number
  windupMs: number
  fadeMs: number
  provenance: 'extracted' | 'fallback'
  match: 'class' | 'family' | 'none'
  extractedFields: readonly Field[]
}
export type AbilitySpecs = {
  abilities: readonly AbilityRecord[]
  slotDirectories: ReadonlyMap<string, ReadonlyMap<Slot, string>>
  tuning: readonly Tuning[]
  resolve: (hint: AbilityHint | string) => AbilitySpec
}

function slotName(input: unknown): Slot {
  check(input === 'Ability1' || input === 'Ability2' || input === 'Grenade' || input === 'Ultimate' ||
    input === 'Passive', 'ability slot')
  return input
}

function measurement(row: Record<string, unknown>): Measurement {
  check(row.unit === 'ms' || row.unit === 'cm', 'measurement unit')
  return { unit: row.unit, value: numberIn(row.value, 'measurement', 0, 1e7) }
}

function parseDirectories(input: unknown) {
  const agents = new Map<string, Map<Slot, string>>()
  for (const [agent, slots] of Object.entries(object(input, 'agents'))) {
    check(/^[a-z][a-z0-9_]{0,63}$/i.test(agent), 'agent')
    const directories = new Map<Slot, string>()
    for (const [slot, value] of Object.entries(object(slots, 'slots'))) {
      const path = name(value, 'slot path', 512)
      check(path.startsWith('/Game/Characters/' + agent + '/') && /^\/(?:[\w]+\/)+$/.test(path), 'slot path')
      directories.set(slotName(slot), path)
    }
    check(directories.size, 'empty agent')
    agents.set(agent, directories)
  }
  check(agents.size > 0 && agents.size <= 128, 'agent count')
  return agents
}

function parseAbility(input: unknown, agents: AbilitySpecs['slotDirectories']): AbilityRecord {
  const row = object(input, 'ability')
  const exactClassPath = name(row.exactClassPath, 'class path', 512)
  const agentCode = name(row.agentCode, 'agent', 64), slot = slotName(row.slot)
  const directory = agents.get(agentCode)?.get(slot)
  check(directory && exactClassPath.startsWith(directory) &&
    /^(?:\w+\/)*(\w+)\.\1_C$/.test(exactClassPath.slice(directory.length)), 'class binding')
  const { category } = row
  check(category === null || category === 'projectile' || category === 'ground' || category === 'summon' ||
    category === 'wall' || category === 'smoke' || category === 'trap' || category === 'blind', 'ability category')
  const supplied = object(row.sources, 'sources'), values = {} as Values
  const sources: AbilityRecord['sources'] = {}
  for (const key of fields) {
    const v = row[key], time = key.endsWith('Ms')
    values[key] = v === null ? null : numberIn(v, key, time || key === 'innerRadiusCm' ? 0 : 0.001, time ? 600000 : 100000)
    if (v !== null) sources[key] = name(supplied[key], 'measurement source', 1024)
  }
  check(Object.keys(sources).length === Object.keys(supplied).length, 'unbound source')
  check(values.innerRadiusCm === null || values.radiusCm !== null && values.innerRadiusCm <= values.radiusCm, 'inner radius')
  const additionalMeasurements = list(row.additionalMeasurements, 128, 'extra measurements').map(input => {
    const extra = object(input, 'extra')
    return { ...measurement(extra), property: name(extra.property, 'property', 256), source: name(extra.source, 'source', 1024) }
  })
  return { exactClassPath, agentCode, slot, category, ...values, sources, additionalMeasurements }
}

export function parseAbilitySpecs(input: unknown): AbilitySpecs {
  const root = documentRoot(input), units = object(root.units, 'units')
  check(units.distance === 'cm' && units.time === 'ms', 'ability units')
  const slotDirectories = parseDirectories(root.slotDirectories)
  const abilities = list(root.abilities, 4096, 'classes', 1).map(row => parseAbility(row, slotDirectories))
  const tuning = list(root.tuning, 1024, 'tuning').map(input => {
    const row = object(input, 'tuning row')
    return { ...measurement(row), key: name(row.key, 'key', 256), table: name(row.table, 'table', 512) }
  })
  return { abilities, slotDirectories, tuning, resolve: indexAbilities(abilities) }
}

export function loadAbilitySpecs(source?: CalibrationSource) {
  return readCalibration(source, parseAbilitySpecs)
}

/** A v1 specKey is an opaque key into the bundled catalogue, never a class path
 * or a number supplied by the replay. Older bundles and catalogues omit it. */
export function eventReference(event: ReplayEvent, agent?: string) {
  const key = 'specKey' in event && event.specKey
  const catalog: unknown = 'reference' in classes && classes.reference
  if (typeof key !== 'string' || key.length > 24 || !record(catalog) || catalog.schemaVersion !== 1 ||
      catalog.status !== 'reviewed' || !record(catalog.classKeys) ||
      !Object.hasOwn(catalog.classKeys, key)) return
  const binding = catalog.classKeys[key]
  if (!Array.isArray(binding)) return
  const [code, , className, slot, kind] = binding
  if (typeof className !== 'string' || typeof code !== 'string' || kind !== event.kind ||
      event.slot !== undefined && byInventory[event.slot] !== slot ||
      agent && labelFor('agents', agent) !== labelFor('agents', code)) return
  // The existing placement catalogue gives a display radius for keyed smokes
  // even without a sidecar. Do not turn timing or maximum-distance rows into areas.
  const placement = classes.placements[className]
  const radius = kind === 'smoke' && placement?.[0] === code && placement[1] === kind ? placement[3] : undefined
  return { className, agent: labelFor('agents', code), radiusCm: finite(radius) && radius > 0 ? radius : undefined }
}

// Display sizes in metres for unknown dimensions. A zero duration means no clock was observed.
// Never use these defaults or a CDO lifetime to extend playback's observed event window.
const defaultSize: Record<AbilityKind, [radius: number, height: number]> = {
  smoke: [4, 4], wall: [0.12, 3], molly: [3, 0.16], recon: [8, 0.12],
  trap: [0.24, 0.32], flash: [0.28, 0.28], ult: [1, 1], projectile: [0.12, 0.12],
}

function classify(category?: string | null, actor = '', slot?: Slot): AbilityKind {
  if (category === 'reveal' || /sonar|recon|losreveal|revealdart|scanpulse/i.test(actor)) return 'recon'
  if (category === 'wall' || category === 'smoke' || category === 'trap' || category === 'recon' ||
      category === 'projectile' || category === 'ult' || category === 'flash' || category === 'molly') return category
  if (category === 'blind') return 'flash'
  if (category === 'ultimate' || slot === 'Ultimate') return 'ult'
  if (category === 'ground' || category === 'patch' || category === 'cells' ||
      category === 'damagezone' || category === 'slow') return 'molly'
  if (/wall|screen|barrier|tunnel|movingcover/i.test(actor)) return 'wall'
  if (/smoke|cage/i.test(actor)) return 'smoke'
  if (/molotov|patch|swarm/i.test(actor)) return 'molly'
  if (/trap|tripwire|tether/i.test(actor)) return 'trap'
  if (/blind|flash|nearsight/i.test(actor)) return 'flash'
  return 'projectile'
}

function geometry(kind: AbilityKind, values: Partial<Values> = {}, match: AbilitySpec['match'] = 'none'): AbilitySpec {
  const extractedFields = fields.filter(field => values[field] != null)
  const [radius, height] = defaultSize[kind]
  const metres = (cm: number | null | undefined, fallback: number) => cm == null ? fallback : cm / 100
  const radiusM = metres(values.radiusCm, radius)
  return {
    kind, radiusM, heightM: metres(values.heightCm, kind === 'smoke' ? radiusM : height),
    lengthM: metres(values.lengthCm, kind === 'wall' ? 3 : radiusM * 2),
    widthM: metres(values.widthCm, kind === 'wall' ? 3.5 : radiusM * 2),
    thicknessM: metres(values.thicknessCm, 0.12), innerRadiusM: metres(values.innerRadiusCm, 0),
    durationMs: values.activeDurationMs ?? 0, windupMs: values.windupMs ?? 0, fadeMs: values.fadeMs ?? 0,
    provenance: extractedFields.length ? 'extracted' : 'fallback', match, extractedFields,
  }
}

const defaults = new Map(Object.keys(defaultSize).map(kind => [kind, geometry(kind as AbilityKind)]))
const shortName = (raw: string) => raw.replace(/^Default__/i, '').replace(/_C(?:_\d+)?$/i, '').toLowerCase()
const familyKey = (agent: string, kind: AbilityKind, slot?: Slot) => labelFor('agents', agent) + '/' + kind + '/' + (slot ?? '')
const placements = new Map(Object.entries(classes.placements).map(([actor, placement]) => [shortName(actor), placement]))

function placementFor(row: AbilityRecord) {
  const binding = placements.get(shortName(row.exactClassPath.split('.').at(-1)!))
  if (binding && binding[0] === row.agentCode && (binding[2] === null || byInventory[binding[2]] === row.slot)) {
    return binding[1]
  }
  return undefined
}

function role(hint: AbilityHint) {
  const actor = hint.className?.split(/[/.]/).at(-1)
  const placement = actor ? placements.get(shortName(actor)) : undefined
  const inputSlot = hint.slot ?? placement?.[2]
  const slot = typeof inputSlot === 'number' ? byInventory[inputSlot] : inputSlot ?? undefined
  // Preserve the viewer's established actor roles (e.g. a cage trigger versus its smoke).
  const category = hint.actorKind ?? hint.kind ?? placement?.[1] ?? actor
  const kind = classify(category?.toLowerCase().replace(/[ _-]/g, ''), actor, slot)
  return { slot, kind }
}

function indexAbilities(rows: AbilityRecord[]): AbilitySpecs['resolve'] {
  const full = new Map<string, AbilitySpec>(), short = new Map<string, AbilitySpec | undefined>()
  const groups = new Map<string, AbilityRecord[]>()
  for (const row of rows) {
    const path = row.exactClassPath.toLowerCase(), leaf = shortName(path.split('.').at(-1)!)
    // A parent ability may be a smoke or ground effect while this actor is its untriggered
    // trap or the controller for a sequence of wall segments. Keep the observed shape.
    const recorded = placementFor(row)
    const kind = classify(recorded === 'wall' || recorded === 'trap' ? recorded : row.category, leaf, row.slot)
    const spec = geometry(kind, row, 'class')
    check(!full.has(path), 'duplicate class')
    full.set(path, spec)
    full.set(path.split('.')[0], spec)
    // A short name can identify two different exports. Require the full path then.
    short.set(leaf, short.has(leaf) ? undefined : spec)
    for (const slot of [row.slot, undefined]) {
      const key = familyKey(row.agentCode, kind, slot)
      const group = groups.get(key) ?? []
      group.push(row)
      groups.set(key, group)
    }
  }
  const families = new Map<string, AbilitySpec>()
  for (const [key, group] of groups) {
    const kind = key.split('/').at(-2) as AbilityKind
    // v1 events lose the class name. Resolve only dimensions shared by known placement variants.
    // Wall dimensions can be recorded on the segment rather than the parent manager.
    const placed = group.filter(placementFor)
    const candidates = kind === 'wall' ? group : placed
    if (!candidates.length) continue
    const values: Partial<Values> = {}
    for (const field of fields) {
      if (field.endsWith('Ms')) continue
      const numbers = candidates.map(r => r[field]).filter(n => n !== null)
      if (numbers.length && (kind === 'wall' || numbers.length === candidates.length) &&
        numbers.every(n => n === numbers[0])) values[field] = numbers[0]
    }
    if (Object.keys(values).length) families.set(key, geometry(kind, values, 'family'))
  }

  return input => {
    const hint = typeof input === 'string' ? { className: input } : input
    if (hint.className) {
      const key = hint.className.toLowerCase().replace(/_c_\d+$/, '_c')
      const spec = key.includes('/') ? full.get(key) : short.get(shortName(key))
      if (spec) return spec
    }
    const { kind, slot } = role(hint)
    const shared = !hint.className && hint.agent && families.get(familyKey(hint.agent, kind, slot))
    return shared || defaults.get(kind)!
  }
}

export function resolveAbilitySpec(specs: AbilitySpecs | undefined, hint: AbilityHint | string): AbilitySpec {
  if (specs) return specs.resolve(hint)
  return defaults.get(role(typeof hint === 'string' ? { className: hint } : hint).kind)!
}

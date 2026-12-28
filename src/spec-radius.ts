import classes from './classes.js'
import type { Bundle, ReplayEvent } from './model.js'

export type SpecRadius = { radius: number, source: 'measured' | 'reference' | 'legacy', note?: string }

const prefix = '++Ares-Core+release-'
const { reference, abilitySlots } = classes
const phases = { smoke: ['smoke', 'fuelSmoke'], ground: ['damage'], trap: ['search', 'detect'] }
const releases = new Map<string, Map<string, { agent: string, slot: number, kind: string, radius: number }>>()

// Use only the bundled global standard-PC comparison. Expand catalog ordinals,
// never a numeric interval that could silently include an unreviewed release.
if (reference.schemaVersion === 1 && reference.status === 'reviewed' &&
    reference.track === 'global' && reference.rules === 'pc-standard') {
  for (const row of reference.rows) {
    if (row.render !== 'radius' || row.sourceKind !== 'reference' || !row.radiusCm) continue
    const [agent, , , inventory, kind] = reference.classKeys[row.classKey]
    const slot = abilitySlots.find(([, , name]) => name === inventory)?.[0]
    if (!slot || kind === 'wall' || kind === 'section' || !phases[kind].includes(row.purpose)) continue
    const [first, last] = row.buildRange.map(build => reference.builds.indexOf(build))
    if (first < 0 || last < first) continue
    for (const build of reference.builds.slice(first, last + 1)) {
      const rows = releases.get(build) ?? new Map()
      rows.set(row.classKey, { agent, slot, kind, radius: row.radiusCm })
      releases.set(build, rows)
    }
  }
}

function referenceRadius(event: ReplayEvent, bundle: Bundle, caster?: string | null) {
  const source = bundle.provenance
  if (!event.specKey || event.points || typeof source.build !== 'string') return
  // An explicit conflicting baseline must never be reinterpreted as global PC.
  for (const meta of [source, source.manifest]) {
    if (meta && ('region' in meta && meta.region !== reference.track ||
      'track' in meta && meta.track !== reference.track ||
      'ruleset' in meta && meta.ruleset !== reference.rules ||
      'rules' in meta && meta.rules !== reference.rules)) return
  }
  const build = source.build.startsWith(prefix) ? source.build.slice(prefix.length) : source.build
  const row = releases.get(build)?.get(event.specKey)
  if (!row || event.kind !== row.kind || event.slot !== row.slot ||
      event.effectAgent !== undefined && event.effectAgent !== row.agent ||
      caster != null && caster !== row.agent) return
  if (event.p !== undefined && (bundle.players?.find(p => p.id === event.p)?.agent ?? caster) !== row.agent) return
  return row.radius
}

/** Observations take precedence. A reference never supplies an event clock or implies coverage. */
export function resolveSpecRadius(event: ReplayEvent, bundle: Bundle, casterAgent?: string | null): SpecRadius | undefined {
  if (event.emptyPatch) return
  if (event.radius !== undefined) return { radius: event.radius, source: 'measured' }
  if (event.specKey && bundle) {
    const radius = referenceRadius(event, bundle, casterAgent)
    if (radius !== undefined) return { radius, source: 'reference' }
  }
  return event.referenceRadius !== undefined ? { radius: event.referenceRadius, source: 'legacy' } : undefined
}

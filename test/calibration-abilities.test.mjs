import test from 'node:test'
import assert from 'node:assert/strict'
import { loadAbilitySpecs, parseAbilitySpecs, resolveAbilitySpec } from '../dist/calibration/ability-specs.js'

const directory = '/Game/Characters/Demo/Utility/'
function row(actor, category = 'smoke', values = {}, subdir = '') {
  return {
    exactClassPath: directory + subdir + actor + '.' + actor + '_C', agentCode: 'Demo', slot: 'Ability1', category,
    radiusCm: null, innerRadiusCm: null, widthCm: null, lengthCm: null, thicknessCm: null, heightCm: null,
    activeDurationMs: null, windupMs: null, fadeMs: null, ...values,
    sources: Object.fromEntries(Object.keys(values).map(k => [k, 'synthetic measurement'])), additionalMeasurements: [],
  }
}
const fixture = (...abilities) => ({ units: { distance: 'cm', time: 'ms' }, slotDirectories: { Demo: { Ability1: directory } },
  tuning: [{ table: 'test', key: 'demo', unit: 'ms', value: 100 }], abilities })

test('full paths, packages, short names and actor suffixes all select one class without guessing another path', async () => {
  const first = row('Cloud', 'smoke', { radiusCm: 375, activeDurationMs: 6800, windupMs: 200, fadeMs: 1200 })
  const pack = await loadAbilitySpecs(new Blob([JSON.stringify(fixture(first))]))
  assert.equal(await loadAbilitySpecs(), undefined)
  const spec = pack.resolve(first.exactClassPath)
  assert.equal(spec.kind, 'smoke')
  assert.equal(spec.radiusM, 3.75)
  assert.equal(spec.heightM, 3.75)
  assert.equal(spec.durationMs, 6800)
  assert.equal(spec.fadeMs, 1200)
  assert.equal(spec.provenance, 'extracted')
  assert.deepEqual(spec.extractedFields, ['radiusCm', 'activeDurationMs', 'windupMs', 'fadeMs'])
  for (const alias of [first.exactClassPath.split('.')[0], 'cloud', 'Cloud_C', 'Default__Cloud_C', 'Cloud_C_42']) {
    assert.equal(resolveAbilitySpec(pack, alias), spec)
  }
  assert.equal(pack.resolve('/Other/Cloud.Cloud_C').provenance, 'fallback')
  assert.equal(pack.resolve('Cloud_C_Unknown').provenance, 'fallback')
})

test('duplicates need exact identity, and ambiguous wall dimensions do not leak into v1 hints', () => {
  const x = row('Shield', 'wall', { heightCm: 305, thicknessCm: 17, activeDurationMs: 1234 })
  const y = row('Shield', 'wall', { heightCm: 405, thicknessCm: 17, activeDurationMs: 4567 }, 'Alt/')
  const pack = parseAbilitySpecs(fixture(x, y))
  assert.equal(pack.resolve('Shield_C').match, 'none')
  assert.equal(pack.resolve(x.exactClassPath).heightM, 3.05)
  assert.equal(pack.resolve(y.exactClassPath).heightM, 4.05)
  const common = pack.resolve({ agent: 'Demo', kind: 'wall', slot: 4 })
  assert.equal(common.match, 'family')
  assert.deepEqual(common.extractedFields, ['thicknessCm'])
  assert.equal(common.thicknessM, 0.17)
  assert.equal(common.durationMs, 0)
  assert.equal(pack.resolve({ agent: 'Demo', kind: 'wall', slot: 5 }).provenance, 'fallback')
  assert.equal(pack.resolve({ agent: 'Demo', kind: 'wall', className: 'Other' }).match, 'none')
})

test('freshly loaded numeric fields stay distinct from general rendering sizes', () => {
  const cloud = row('Zone', 'smoke')
  const delay = row('Dart', 'projectile', { windupMs: 300 })
  const ping = row('SonarPing', 'projectile', { radiusCm: 1234 })
  const pack = parseAbilitySpecs(fixture(cloud, delay, ping))
  assert.equal(pack.resolve('Zone').provenance, 'fallback')
  assert.equal(pack.resolve('Dart').provenance, 'extracted')
  assert.equal(pack.resolve('Dart').windupMs, 300)
  assert.equal(pack.resolve('SonarPing').kind, 'recon')
  assert.equal(pack.resolve('SonarPing').radiusM, 12.34)
  for (const [kind, expected] of [['smoke', 'smoke'], ['ground', 'molly'], ['patch', 'molly'], ['wall', 'wall'],
    ['blind', 'flash'], ['trap', 'trap'], ['ultimate', 'ult'], ['recon', 'recon'], ['ability', 'projectile']]) {
    const spec = resolveAbilitySpec(undefined, { kind })
    assert.equal(spec.kind, expected)
    assert.equal(spec.provenance, 'fallback')
    assert.ok([spec.radiusM, spec.heightM, spec.lengthM, spec.thicknessM].every(n => Number.isFinite(n) && n > 0))
  }
})

test('fallback placement roles distinguish wall managers, untriggered traps and area actors', () => {
  for (const [name, kind] of [
    ['GameObject_CableJam_CableDeployer_Precomputed_C_123', 'wall'],
    ['GameObject_Gumshoe_Q_CageTrap', 'trap'], ['Zone_Gumshoe_Q_Cage_C', 'smoke'],
    ['GameObject_Nox_WallTrap', 'trap'], ['GameObject_Mage_X_TidalWave', 'wall'],
    ['GameObject_Hunter_Q_SonarBolt', 'recon'], ['GameObject_Killjoy_X_Bomb', 'ult'],
  ]) {
    const spec = resolveAbilitySpec(undefined, name)
    assert.equal(spec.kind, kind)
    assert.equal(spec.provenance, 'fallback')
  }
  for (const [actorKind, kind] of [['Damage_Zone', 'molly'], ['Reveal', 'recon'], ['Slow', 'molly'], ['Blind', 'flash']]) {
    assert.equal(resolveAbilitySpec(undefined, { actorKind, kind: 'ability' }).kind, kind)
  }
})

test('observed actor roles override parent categories only for the correct agent and slot', () => {
  function role(agentCode, slot, actor, category) {
    const dir = '/Game/Characters/' + agentCode + '/Demo/'
    const entry = { ...row(actor, category), agentCode, slot, exactClassPath: dir + actor + '.' + actor + '_C' }
    const pack = parseAbilitySpecs({ ...fixture(entry), slotDirectories: { [agentCode]: { [slot]: dir } } })
    return pack.resolve(entry.exactClassPath).kind
  }
  assert.equal(role('Mage', 'Ultimate', 'GameObject_Mage_X_TidalWave', 'ground'), 'wall')
  assert.equal(role('Gumshoe', 'Ability1', 'GameObject_Gumshoe_Q_CageTrap', 'smoke'), 'trap')
  assert.equal(role('Gumshoe', 'Ability2', 'GameObject_Gumshoe_Q_CageTrap', 'smoke'), 'smoke')
  assert.equal(role('Demo', 'Ability1', 'GameObject_Gumshoe_Q_CageTrap', 'smoke'), 'smoke')
})

test('reject unaudited values, implausible sizes, duplicate paths, bad categories and unbound slots', () => {
  for (const mutate of [
    (r, f) => { f.units.time = 's' },
    (r, f) => { f.abilities.push(r) },
    (r, f) => { f.tuning[0].unit = 'm' },
    r => { r.sources = {} },
    r => { r.sources.heightCm = 'unsourced' },
    r => { r.exactClassPath = directory + '../Actor.Actor_C' },
    r => { r.slot = 'Magic' },
    r => { r.agentCode = 'Other' },
    r => { r.category = 'unknown' },
    r => { r.radiusCm = -2 },
    r => { r.radiusCm = 1e25 },
    r => { r.heightCm = Infinity },
    r => { r.additionalMeasurements = Array(129).fill({}) },
  ]) {
    const record = row('Utility', 'smoke', { radiusCm: 250 })
    const data = fixture(record)
    mutate(record, data)
    assert.throws(() => parseAbilitySpecs(data), /Invalid calibration/)
  }
})

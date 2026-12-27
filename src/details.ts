import { number, t } from './i18n.js'
import type { MessageKey } from './i18n.js'
import { KINDS, record, timestamp } from './model.js'
import type { Provenance, Status } from './model.js'
import { escapeHTML as esc } from './ui.js'

const layerKeys = new Set<MessageKey>([...KINDS, 'movement', 'teams', 'players', 'rounds', 'credits', 'weapon',
  'armor', 'armorType', 'regenPool', 'hp', 'overheal', 'ult', 'assists', 'actorMotion', 'loadouts', 'equippedSlot', 'summon',
  'respawnPoses', 'magazineAmmo', 'reserveAmmo', 'reloading', 'temporary', 'mapClicks', 'mapCursor', 'identifiedDeaths'])
const availability: Record<Status, MessageKey> = {
  present: 'present', unavailable: 'unavailable', partial: 'limited', empty: 'empty',
}
const reports: Record<string, MessageKey> = {
  rounds: 'rounds', engagements: 'reportEngagements', ability_resources: 'reportAbilities', map_targeting: 'reportTargeting',
  lives: 'reportLives', spike_carrier: 'reportCarrier', spike_interactions: 'reportAttempts', active_effects: 'reportEffects',
  armor: 'reportArmor', damage_events: 'reportDamage', firing: 'reportFiring', blinds: 'reportBlinds',
  patch_geometry: 'reportGeometry', ground_volumes: 'reportGround', cellular_patches: 'reportCells',
}
const statuses: Record<string, MessageKey> = {
  ok: 'reportReady', missing: 'reportMissing', 'requires checkpoints': 'reportCheckpoints',
  rejected: 'reportRejected', invalid: 'reportInvalid', unsupported: 'reportVersion',
}

export function details(p: Provenance, simultaneous = 0) {
  const metric = (key: string, value: string, style = '') =>
    `<div class="metric"><span>${esc(key)}</span><b class="${style}">${esc(value)}</b></div>`
  const heading = (key: MessageKey) => '<h3>' + t(key) + '</h3>'
  const build = p.build?.replace(/^\+\+Ares-Core\+release-/, '')
  const data = [
    heading('dataTitle'),
    metric(t('source'), p.source === 'synthetic' ? t('synthetic') : p.source === 'jsonl' ? 'vrfkit JSONL' : p.source),
    metric(t('build'), build?.startsWith('china-') ? t('chinaBuild', build.slice(6)) : build || t('unavailable')),
    metric('vrfkit', p.vrfkitVersion ?? t('unavailable')),
    metric(t('identity'), t(p.redacted ? 'anonymous' : 'private')),
    metric(t('movement'), p.sampleHz ? p.sampleHz + ' Hz' : t('originalTimes')),
    p.source === 'synthetic' ? '<p>' + t('syntheticHelp') + '</p>' : '',
    '<p>' + t('dataGuide') + '</p>',
  ]
  const rows = []
  for (const [key, report] of Object.entries(p.extractors ?? {})) {
    if (!Object.hasOwn(reports, key) || !record(report)) continue
    const status = typeof report.status === 'string' ? report.status : ''
    const label = t(Object.hasOwn(statuses, status) ? statuses[status] : 'unavailable')
    const count = timestamp(report.rows) ? ' · ' + number(report.rows) : ''
    rows.push(metric(t(reports[key]), label + count, status === 'ok' ? 'present' : 'partial'))
  }
  if (rows.length) data.push(`<details id="extractor-status"><summary>${t('reportTitle')}</summary>`, ...rows, '</details>')
  data.push(heading('layers'))
  for (const [key, status] of Object.entries(p.layers)) {
    const amount = p.counts[key]
    const title = layerKeys.has(key as MessageKey) ? t(key as MessageKey) : key
    const count = typeof amount === 'number' ? ' · ' + number(amount) : ''
    data.push(metric(title, t(availability[status]) + count, status))
  }
  data.push(heading('diagnostics'))
  if (simultaneous) data.push(metric(t('simultaneousLife'), number(simultaneous)))
  let shown = 0
  for (const [key, count] of Object.entries(p.diagnostics)) {
    if (!count || !Object.hasOwn(diagnostics, key)) continue
    data.push(metric(t(diagnostics[key]), number(count)))
    shown++
  }
  const recorded = Object.values(p.diagnostics).filter(Boolean).length
  if (!recorded && !simultaneous) data.push('<p>' + t('noProblems') + '</p>')
  if (shown < recorded) data.push('<p>' + t('otherIssues') + '</p>')
  data.push(`<details><summary>${t('raw')}</summary><pre>${esc(JSON.stringify(p, null, 2))}</pre></details>`)
  return data.join('')
}

const diagnostics: Record<string, MessageKey> = {
  multipleMaps: 'multipleMaps', ambiguousRounds: 'ambiguousRounds', ambiguousCastClock: 'ambiguousCastClock',
  sparseCastArrays: 'sparseCastArrays', invalidCastArrays: 'invalidCastArrays',
  legacyDeathLayout: 'legacyDeathLayout', ambiguousShotOrigin: 'ambiguousShotOrigin', unverifiedContacts: 'unverifiedContacts',
  invalidTime: 'invalidTime', invalidPhaseOrder: 'invalidPhaseOrder', duplicateBoundaries: 'duplicateBoundaries',
  nonFinite: 'invalidNumbers', duplicateTimes: 'duplicateTimes', parked: 'parking', unknownPawn: 'unattributed',
  ambiguousPawns: 'ambiguous', conflictingTeam: 'teamConflict', unmatchedKillDamage: 'unmatched',
  omittedPlantSite: 'defaultSite', conflictingPlantSite: 'siteConflict', unknownPlantSite: 'unknownSite',
  ultimateMarkers: 'ultimateMarkers', unresolved: 'unattributed', filteredPawns: 'filtered', skippedMovement: 'skipped',
  unplacedCast: 'unplaced', unplacedArmorLife: 'unplacedArmor', missingArmorSection: 'missingArmor',
  unsegmented: 'noRounds', unresolvedShooter: 'shooterUnknown', unresolvedCarrier: 'carrierUnknown',
  invalidEffectInterval: 'invalidInterval', invalidVector: 'invalidVector', malformedEffects: 'malformedEffects',
  noEffectPosition: 'noEffectPosition', preRoundEvent: 'preRoundEvent', unplacedAttempts: 'unplacedAttempts',
  unplacedMotion: 'unplacedMotion', unverifiedEventLayout: 'unverifiedLayout', unverifiedFieldLayout: 'unverifiedField',
  unverifiedClutches: 'unverifiedClutches', verifiedKillCredit: 'verifiedKillCredit',
  unplacedTarget: 'unplacedTarget', offMapCursor: 'offMapCursor',
  rejectedWallPoint: 'rejectedWallPoint', unverifiedFragment: 'unverifiedFragment',
  unorderedResetSamples: 'unorderedResetSamples',
  incompleteShots: 'incompleteShots',
}

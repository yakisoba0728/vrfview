import type { CoachingSnapshot } from './coaching/index.js'
import { heatLabels } from './coaching/strings.js'
import type { Origin } from './wasm-drop/types.js'
import { nativeDiagnostics, number, t } from './i18n.js'
import type { MessageKey } from './i18n.js'
import { families } from './review/types.js'
import { layerKeys } from './coverage.js'
import { record, timestamp } from './model.js'
import type { Bundle, Provenance, Status } from './model.js'
import { escapeHTML as esc } from './ui.js'

const availability: Record<Status, MessageKey> = {
  present: 'present', unavailable: 'unavailable', partial: 'limited', empty: 'empty',
}
const reports: Record<string, MessageKey> = {
  rounds: 'rounds', engagements: 'reportEngagements', ability_resources: 'reportAbilities', map_targeting: 'reportTargeting',
  lives: 'reportLives', spike_carrier: 'reportCarrier', spike_interactions: 'reportAttempts', active_effects: 'reportEffects',
  armor: 'reportArmor', damage_events: 'reportDamage', firing: 'reportFiring', blinds: 'reportBlinds',
  wall_paths: 'reportWalls', match_observations: 'reportMatch', ultimate_balance: 'reportBalance',
  item_custody: 'reportCustody', ability_lineage: 'reportSkills', effect_phases: 'reportPhases', ultimate_evidence: 'reportOrbs',
  patch_geometry: 'reportGeometry', ground_volumes: 'reportGround', cellular_patches: 'reportCells',
}
const statuses: Record<string, MessageKey> = {
  ok: 'reportReady', missing: 'reportMissing', 'requires checkpoints': 'reportCheckpoints',
  rejected: 'reportRejected', invalid: 'reportInvalid', unsupported: 'reportVersion',
}

const observations: Record<string, MessageKey> = {
  projectiles: 'recordedProjectiles', ultimateMarkers: 'ultimateMarkers', verifiedKillCredit: 'verifiedKillCredit',
  resetCorrections: 'resetCorrections', unplayedAwards: 'unplayedAwards', estimatedCastTime: 'estimatedCastTime',
}

function source(p: Provenance) {
  if (p.source === 'synthetic') return t('synthetic')
  if (p.source === 'valplay') return t(p.tables?.fields === undefined ? 'directValplay' : 'pairedValplay')
  if (p.source === 'jsonl') return t('directJSONL')
  if (p.source !== 'vrfkit') return t('otherSource')
  if (p.projection === 'native') return t('directNative')
  if (p.projection === 'parquet') return t('directParquet')
  if (p.projection === 'enriched') return t('enrichedParquet')
  if (!p.projection && p.extractors) {
    return t(Object.values(p.extractors).some(r => record(r) && r.status === 'ok') ? 'enrichedParquet' : 'directParquet')
  }
  // Older native exports identified the main stream only in their notes and counters.
  if (!p.projection && p.notes?.some(n => n.startsWith('Main stream only.')) &&
    ['packets', 'frames', 'replay_data_chunks', 'decode_errors'].every(k => timestamp(p.manifest[k]))) return t('directNative')
  return 'vrfkit'
}

const coverageKeys = {
  positions: ['movement'], kills: ['kill'], deaths: ['kill'], first: ['kill'], firstloss: ['kill'], plants: ['plant'],
  placements: ['smoke', 'ground', 'trap'], coverage: ['smoke', 'patch'],
} as const
const coverageText = {
  unavailable: 'unavailable', empty: 'noRecordsHere', partial: 'limited', present: 'recordedHere',
} as const

/** Zero hits in a filter are not evidence that a source could record the layer. */
export function recordingStatus(layers: Provenance['layers'], keys: readonly string[], observed?: number, gaps = false): Status {
  const values = keys.map(key => layers[key] ?? 'unavailable')
  const missing = values.includes('unavailable')
  if (gaps || values.includes('partial')) return 'partial'
  if (missing && (observed || values.some(v => v !== 'unavailable'))) return 'partial'
  if (missing) return 'unavailable'
  if (observed !== undefined) return observed ? 'present' : 'empty'
  return values.includes('present') ? 'present' : 'empty'
}

export function recordingLine(data: Bundle, origin?: Origin, review?: CoachingSnapshot, hidden = false) {
  const { provenance: p, review: evidence, reviewWarnings } = data
  const parts = [origin === 'direct-vrf' ? t('rawSource') : source(p)]
  const add = (name: MessageKey, status: Status) => parts.push(t(name) + ' · ' + t(coverageText[status]))
  if (!hidden) {
    add('movement', recordingStatus(p.layers, ['movement']))
    add('utilityAreas', recordingStatus(p.layers, coverageKeys.coverage))
    const accepted = families.some(key => {
      const rows = evidence?.[key]
      return Array.isArray(rows) ? rows.length > 0 : !!rows
    })
    const issues = reviewWarnings?.length || families.some(key => p.layers[key] === 'partial')
    add('evidence', issues ? 'partial' : accepted ? 'present' :
      families.some(key => evidence?.[key] !== undefined || p.layers[key] === 'empty') ? 'empty' : 'unavailable')
  } else parts.push(t('reviewSpoilers'))
  if (review?.rounds.length) {
    const g = review.grid
    const gaps = !!(g.missingPosition || g.missingGeometry || g.offGrid || review.scope.partial || review.scope.unknown)
    add(heatLabels[g.mode], recordingStatus(p.layers, coverageKeys[g.mode], g.observations, gaps))
  } else if (review) parts.push(t('noMatchingRounds'))
  return parts.join('  /  ')
}

export function details(p: Provenance, simultaneous = 0, hideResults = false, origin?: Origin) {
  const metric = (key: string, value: string, style = '') =>
    `<div class="metric"><span>${esc(key)}</span><b class="${style}">${esc(value)}</b></div>`
  const heading = (key: MessageKey) => '<h3>' + t(key) + '</h3>'
  const build = p.build?.replace(/^\+\+Ares-Core\+release-/, '')
  const data = [
    heading('dataTitle'),
    metric(t('source'), origin === 'direct-vrf' ? t('rawSource') : source(p)),
    origin === 'direct-vrf' ? '<p>' + t('rawScope') + '</p><p>' + t('rawTools') + '</p>' : '',
    metric(t('build'), build?.startsWith('china-') ? t('chinaBuild', build.slice(6)) : build || t('unavailable')),
    metric('vrfkit', p.vrfkitVersion ?? t('unavailable')),
    metric(t('identity'), t(p.redacted ? 'anonymous' : 'private')),
    metric(t('movement'), p.sampleHz === undefined ? t('unavailable') : p.sampleHz ? number(p.sampleHz) + ' Hz' : t('originalTimes')),
    p.source === 'synthetic' ? '<p>' + t('syntheticHelp') + '</p>' : '',
    '<p>' + t('dataGuide') + '</p>',
  ]
  // Full report counts, diagnostics and raw provenance can reveal outcomes ahead of the playhead.
  if (hideResults) return data.join('') + '<p>' + t('evidenceHide') + '</p>'
  const rows = []
  for (const [key, report] of Object.entries(p.extractors ?? {})) {
    if (!Object.hasOwn(reports, key) || !record(report)) continue
    const status = typeof report.status === 'string' ? report.status : ''
    const label = t(Object.hasOwn(statuses, status) ? statuses[status] : 'unavailable')
    const count = timestamp(report.rows) ? ' · ' + number(report.rows) : ''
    rows.push(metric(t(reports[key]), label + count, status === 'ok' ? 'present' : 'partial'))
  }
  if (rows.length) data.push(`<details id="extractor-status"><summary>${t('reportTitle')}</summary>`, ...rows, '</details>')
  data.push(heading('layers'), '<p>' + t('coverageGuide') + '</p>')
  const missing = []
  let extra = Object.keys(p.layers).length
  for (const key of layerKeys) {
    const title = t(key === 'ultReady' ? 'readinessLayer' : key)
    if (!Object.hasOwn(p.layers, key)) { missing.push(title); continue }
    extra--
    const amount = p.counts[key], status = p.layers[key]
    const count = typeof amount === 'number' ? ' · ' + number(amount) : ''
    data.push(metric(title, t(availability[status]) + count, status))
  }
  if (missing.length) data.push('<details><summary>' + t('unreported') + ' · ' + number(missing.length) +
    '</summary><p>' + esc(missing.join(', ')) + '</p></details>')
  const evidence = []
  let findings = 0
  for (const key of families) {
    if (!Object.hasOwn(p.layers, key)) continue
    extra--
    const status = p.layers[key], amount = p.counts[key]
    evidence.push(metric(t(key), t(availability[status]) + (amount === undefined ? '' : ' · ' + number(amount)), status))
    for (const reason of ['Rejected', 'Ambiguous', 'Conflict', 'NoLink', 'Unsupported'] as const) {
      const n = p.diagnostics['review_' + key + '_' + reason]
      if (n) {
        evidence.push(metric(t(('review' + reason) as MessageKey, number(n)), t('limited'), 'partial'))
        findings++
      }
    }
  }
  if (evidence.length) {
    data.push(heading('evidence'), ...evidence)
    if (p.counts.wallVertices !== undefined) data.push(metric(t('reviewPoints'), number(p.counts.wallVertices)))
  }
  if (extra) data.push(metric(t('moreLayers'), number(extra)))
  for (const [key, message] of Object.entries(observations)) {
    if (p.diagnostics[key] > 0) data.push(metric(t(message), number(p.diagnostics[key])))
  }
  data.push(heading('diagnostics'))
  if (simultaneous) data.push(metric(t('simultaneousLife'), number(simultaneous)))
  let shown = findings
  for (const [key, count] of Object.entries(p.diagnostics)) {
    if (!count || Object.hasOwn(observations, key)) continue
    if (Object.hasOwn(diagnostics, key)) data.push(metric(t(diagnostics[key]), number(count)))
    else if (Object.hasOwn(nativeDiagnostics, key)) data.push(metric(t(key as keyof typeof nativeDiagnostics), number(count)))
    else continue
    shown++
  }
  const recorded = Object.entries(p.diagnostics).filter(([key, n]) => n && !Object.hasOwn(observations, key)).length
  if (!recorded && !simultaneous) data.push('<p>' + t('noProblems') + '</p>')
  if (shown < recorded) data.push('<p>' + t('otherIssues') + '</p>')
  data.push(`<details><summary>${t('raw')}</summary><pre>${esc(JSON.stringify(p, null, 2))}</pre></details>`)
  return data.join('')
}

const diagnostics: Record<string, MessageKey> = {
  multipleMaps: 'multipleMaps', ambiguousRounds: 'ambiguousRounds', ambiguousCastClock: 'ambiguousCastClock',
  conflictingResults: 'conflictingResults', rejectedResults: 'rejectedResults',
  sparseCastArrays: 'sparseCastArrays', invalidCastArrays: 'invalidCastArrays',
  legacyDeathLayout: 'legacyDeathLayout', ambiguousShotOrigin: 'ambiguousShotOrigin', unverifiedContacts: 'unverifiedContacts',
  invalidTime: 'invalidTime', invalidPhaseOrder: 'invalidPhaseOrder', duplicateBoundaries: 'duplicateBoundaries',
  nonFinite: 'invalidNumbers', duplicateTimes: 'duplicateTimes', parked: 'parking', unknownPawn: 'unattributed',
  ambiguousAgents: 'agentConflict', ambiguousPawns: 'ambiguous', conflictingTeam: 'teamConflict', unmatchedKillDamage: 'unmatched',
  omittedPlantSite: 'defaultSite', conflictingPlantSite: 'siteConflict', unknownPlantSite: 'unknownSite',
  unresolved: 'unattributed', filteredPawns: 'filtered', skippedMovement: 'skipped',
  unplacedCast: 'unplaced', unplacedArmorLife: 'unplacedArmor', missingArmorSection: 'missingArmor',
  unsegmented: 'noRounds', unresolvedShooter: 'shooterUnknown', unresolvedCarrier: 'carrierUnknown',
  invalidEffectInterval: 'invalidInterval', invalidVector: 'invalidVector', malformedEffects: 'malformedEffects',
  noEffectPosition: 'noEffectPosition', preRoundEvent: 'preRoundEvent', unplacedAttempts: 'unplacedAttempts',
  unplacedMotion: 'unplacedMotion', unverifiedEventLayout: 'unverifiedLayout', unverifiedFieldLayout: 'unverifiedField',
  unverifiedClutches: 'unverifiedClutches',
  unplacedTarget: 'unplacedTarget', offMapCursor: 'offMapCursor',
  rejectedWallPoint: 'rejectedWallPoint', unverifiedFragment: 'unverifiedFragment',
  unorderedResetSamples: 'unorderedResetSamples',
  incompleteShots: 'incompleteShots',
}

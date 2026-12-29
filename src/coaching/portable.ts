/** Strict, local vrfkit.compare v1 import. No replay, URL or arbitrary strings survive. */
import { join } from '../descriptions.js'
import { number, t } from '../i18n.js'
import { record, timestamp } from '../model.js'
import type { Bundle } from '../model.js'
import { scoreOnly } from '../rounds.js'
import type { CoachingSnapshot, Metric } from './index.js'

const roles = { attack: ['win', 'plant', 'post_plant'], defense: ['win', 'retake', 'half'] } as const
type Role = keyof typeof roles
type Key = typeof roles[Role][number]
type Profile = 'match_report_v1' | 'gameplay_v1'
export type Portable = {
  profile: Profile, build: string, role: Role, selectedTeam: boolean, metrics: Partial<Record<Key, Metric>>
}
const build = /^(?:11\.(?:0[6-9]|1[01])|12\.(?:0[0-9]|1[01])|13\.(?:0[01245689]|1[01])|china-13\.11)$/
const limit = 16 * 1024

function check(ok: unknown): asserts ok {
  if (!ok) throw new TypeError('Invalid comparison')
}

function exact(row: unknown, names: string): asserts row is Record<string, unknown> {
  const fields = names.split(' ')
  check(record(row) && Object.keys(row).length === fields.length && fields.every(k => Object.hasOwn(row, k)))
}

export function parseComparison(bytes: Uint8Array): Portable {
  check(bytes.length && bytes.length <= limit)
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  // The producer emits ASCII tokens and unsigned decimal integers. Restrict the lexical form too
  // so exponents, escape aliases and fractional numbers rounded by JSON.parse cannot change counts.
  check(!/[^\t\r\n :,{}0-9]/.test(text.replace(/"[A-Za-z0-9_.-]+"/g, '')))
  const input: unknown = JSON.parse(text)
  exact(input, 'schema version definitions profile build scope metrics')
  check(input.schema === 'vrfkit.compare' && input.version === 1 && input.definitions === 1)
  check(input.profile === 'match_report_v1' || input.profile === 'gameplay_v1')
  check(typeof input.build === 'string' && build.test(input.build))
  exact(input.scope, 'perspective role')
  const { role, perspective } = input.scope
  check(role === 'attack' || role === 'defense')
  check(perspective === 'selected_team' || perspective === 'role_population')
  check(record(input.metrics))
  const entries = Object.entries(input.metrics)
  // Colons cannot appear in any permitted token. Each object member needs precisely one.
  check(entries.length && text.split(':').length === 1 + 7 + 2 + 4 * entries.length)
  const metrics: Portable['metrics'] = {}
  for (const [key, row] of entries) {
    check(roles[role].some(k => k === key))
    exact(row, 'observed eligible unknown')
    const { observed, eligible, unknown } = row
    check(timestamp(observed) && timestamp(eligible) && timestamp(unknown) && observed <= eligible &&
      Number.isSafeInteger(eligible + unknown))
    metrics[key as Key] = { observed, eligible, unknown }
  }
  return { profile: input.profile, build: input.build, role, selectedTeam: perspective === 'selected_team', metrics }
}

/** Only played team wins have an independent v1 adapter. Native bundles omit the declaration clock
 * required by gameplay_v1. Point, plant and half metrics have separate source-loss policies. */
export function portableDelta(a: Portable, bundle: Bundle, b: CoachingSnapshot, hidden: boolean) {
  const left = a.metrics.win, right = b.wins, { scope } = b, p = bundle.provenance
  if (hidden || !left?.eligible || !right.eligible || left.unknown || right.unknown ||
      a.profile !== 'match_report_v1' || p.source !== 'vrfkit' || p.projection !== 'enriched' ||
      p.build !== '++Ares-Core+release-' + a.build || scope.side !== a.role ||
      !!scope.team !== a.selectedTeam || scope.individual || scope.partial || scope.unknown ||
      p.layers.transitions !== 'present' || !bundle.review?.transitions ||
      bundle.reviewWarnings?.some(w => !w.family || w.family === 'transitions')) return
  const ok = (key: string) => {
    const report = p.extractors?.[key]
    return record(report) && report.status === 'ok'
  }
  if (!ok('rounds') || !ok('match_observations')) return
  const buys = new Set<number>(), results = new Set<number>()
  for (const { r, phase } of bundle.review.transitions) {
    if (phase === 'result') results.add(r)
    if (phase === 'buy') buys.add(r)
  }
  let eligible = 0, wins = 0
  for (const n of b.rounds) {
    const row = bundle.rounds[n - 1]
    if (scoreOnly(row)) {
      if (row.result !== 'surrendered' || !row.scoreAward) return
      continue
    }
    if (!buys.has(n) || !results.has(n) || row.sourceNumber !== n - 1 || !row.attack || !row.winner ||
        !row.hasPlayedResult || !row.result || !['elimination', 'defuse', 'detonate', 'time_expired'].includes(row.result)) return
    eligible++
    if ((row.attack === row.winner) === (a.role === 'attack')) wins++
  }
  if (right.eligible !== eligible || right.observed !== wins) return
  return 100 * (right.observed / right.eligible - left.observed / left.eligible)
}

const labels = { win: 'reviewTeamWins', plant: 'reviewTeamPlants', post_plant: 'reviewPostPlant',
  retake: 'reviewRetake', half: 'reviewHalf' } as const

export class Imported {
  constructor(private value: Portable) {}

  describe(bundle: Bundle, snapshot: CoachingSnapshot, hidden: boolean) {
    if (hidden) return ''
    const a = this.value
    const lines = [join('A', a.build, t(a.role === 'attack' ? 'attack' : 'defend'),
      t(a.selectedTeam ? 'reviewSingleTeam' : 'reviewPopulation'), t(a.profile === 'gameplay_v1' ? 'reviewNative' : 'reviewReport'))]
    for (const key of roles[a.role]) {
      const m = a.metrics[key]
      if (m) lines.push(join(t(labels[key]), number(m.observed) + ' / ' + number(m.eligible), t('reviewMissing', number(m.unknown))))
    }
    const points = portableDelta(a, bundle, snapshot, hidden)
    const rounded = points === undefined ? undefined : Math.round(points * 10) / 10
    lines.push(rounded === undefined ? t('reviewNoDelta') :
      join(t('reviewTeamWins'), t('reviewDelta', (rounded > 0 ? '+' : '') + number(rounded))))
    return lines.join('\n')
  }
}

export async function importComparison(file: Blob) {
  check(file.size > 0 && file.size <= limit)
  return new Imported(parseComparison(new Uint8Array(await file.arrayBuffer())))
}

/** A local preview can describe a view, never identify or load a source. */
import { palette } from '../drawing.js'
import type { Stroke } from '../drawing.js'
import type { Point, Round } from '../model.js'
import { inRound, roundIndex } from '../time.js'
import { normalizeFilter } from './filter.js'
import type { CoachingFilter } from './filter.js'
import type { HeatMode } from './heat.js'
import { heatLabels } from './strings.js'

const fields = ['review', 'r', 'ms', 'rs', 'team', 'side', 'who', 'hm', 'ink']
const tools = { a: 'arrow', p: 'pen', c: 'circle', r: 'ruler' } as const
type Kind = keyof typeof tools
export const maxCode = 1800

function check(ok: unknown): asserts ok {
  if (!ok) throw new TypeError('Invalid view code')
}
function positive(s: string) {
  check(/^[1-9][0-9]*$/.test(s) && Number.isSafeInteger(Number(s)))
  return Number(s)
}

function selection(text: string, count: number) {
  if (text === 'current' || text === 'all') return text
  const groups = text.split('.'), out: number[] = []
  check(groups.length <= 32)
  for (const g of groups) {
    const ends = g.split('-')
    const first = positive(ends[0]), last = positive(ends.at(-1)!)
    check(ends.length <= 2 && first <= last && first > (out.at(-1) ?? 0) && last <= count &&
      last - first < 128 - out.length)
    for (let n = first; n <= last; n++) out.push(n)
  }
  return out
}

export function rangeText(rounds: readonly number[] | 'all' | 'current') {
  if (typeof rounds === 'string') return rounds
  const result: string[] = []
  for (let a = 0; a < rounds.length; a++) {
    const start = rounds[a]
    while (rounds[a + 1] === rounds[a] + 1) a++
    result.push(start === rounds[a] ? String(start) : start + '-' + rounds[a])
  }
  return result.join('.')
}

function coordinate(value: string) {
  const n = Number(value)
  check(/^(?:0|-?[1-9][0-9]*)$/.test(value) && Math.abs(n) <= 32767)
  return n * 25
}

function drawings(ink: string) {
  const records = ink.split('~')
  check(records.length <= 6)
  let size = 0
  return records.map((record): Stroke => {
    const [tag, ...values] = record.split('.')
    check(/^[apcr][0-3]$/.test(tag))
    const tool = tools[tag[0] as Kind], color = palette[Number(tag[1])]
    const count = values.length / 2
    size += count
    check(Number.isInteger(count) && count >= 2 && count <= (tool === 'pen' ? 32 : 2) && size <= 64)
    const points: Point[] = []
    for (let i = 0; i < values.length; i += 2) points.push([coordinate(values[i]), coordinate(values[i + 1])])
    check(points.some(([x, y]) => x !== points[0][0] || y !== points[0][1]))
    return { tool, color, points }
  })
}

export function parseView(code: string, rounds: Round[]) {
  check(code.length <= maxCode && code.startsWith('#review=1&') && !/[^A-Za-z0-9#&=.~-]/.test(code))
  const entries = new Map<string, string>()
  for (const item of code.slice(1).split('&')) {
    const [key, value, ...extra] = item.split('=')
    check(fields.includes(key) && value && !extra.length && !entries.has(key))
    entries.set(key, value)
  }
  const read = (key: string) => entries.get(key) ?? ''
  const round = positive(read('r')), offset = read('ms') === '0' ? 0 : positive(read('ms'))
  check(round <= rounds.length)
  const t = rounds[round - 1].start + offset
  check(Number.isSafeInteger(t) && inRound(rounds, round - 1, t))
  const side = read('side'), team = read('team'), who = read('who'), mode = read('hm')
  check(side === 'all' || side === 'attack' || side === 'defend')
  check(team === '' || team === 'Red' || team === 'Blue')
  check(!who || who === 'pick')
  check(mode === 'off' || Object.hasOwn(heatLabels, mode))
  return { t, round, offset, rounds: selection(read('rs'), rounds.length), side, team, pick: !!who,
    mode: mode as HeatMode | 'off', strokes: entries.has('ink') ? drawings(read('ink')) : [] } as const
}
export type View = ReturnType<typeof parseView>

export function encodeView(rounds: Round[], time: number, filter: CoachingFilter, mode: HeatMode | 'off',
                           strokes: Stroke[] = []) {
  const t = Math.floor(time), i = roundIndex(rounds, t), scope = normalizeFilter(filter)
  let text = '#review=1&r=' + (i + 1) + '&ms=' + (t - rounds[i].start) + '&rs=' + rangeText(scope.rounds)
  text += '&side=' + (scope.side === 'defense' ? 'defend' : scope.side ?? 'all')
  if (scope.team) text += '&team=' + scope.team
  if (scope.playerIds !== 'all') text += '&who=pick'
  text += '&hm=' + mode
  if (strokes.length) {
    check(strokes.length <= 6)
    text += '&ink=' + strokes.map(s => {
      check(s.points.length <= 32)
      const key = (Object.keys(tools) as Kind[]).find(k => tools[k] === s.tool)
      check(key)
      const values = s.points.flat().map(n => Math.round(n / 25))
      return key + palette.indexOf(s.color) + '.' + values.join('.')
    }).join('~')
  }
  parseView(text, rounds)
  return text
}

import type { Sketch, Stroke } from './drawing.js'
import { language, number, t } from './i18n.js'
import type { MessageKey } from './i18n.js'
import type { Point } from './model.js'
import { el, input } from './ui.js'

export const limits = { strokes: 6, pen: 32, total: 64, cm: 25, coordinate: 32767, characters: 1800 } as const
export const inkTools = { a: 'arrow', p: 'pen', c: 'circle', r: 'ruler' } as const
export const palette = ['#ffce65', '#8ce4ff', '#ff929c', '#8affb4']
function units(v: number) {
  const q = Math.round(v / limits.cm)
  return q === 0 ? 0 : q // The wire format has one spelling of zero.
}
const tags = Object.keys(inkTools) as (keyof typeof inkTools)[]

/** Compute the exact suffix the encoder will use. Never serialize an arbitrary
 * property, or copy an unbounded pen path into the preview. */
export function drawingEligibility(strokes: readonly Stroke[], header = 0) {
  const total = strokes.reduce((n, s) => n + s.points.length, 0)
  const pen = strokes.reduce((n, s) => s.tool === 'pen' ? Math.max(n, s.points.length) : n, 0)
  const counts = { strokes: strokes.length, total, pen }
  const result = (rule?: MessageKey, wire = '') => ({ ...counts, rule, wire, length: header + wire.length })
  if (strokes.length > limits.strokes) return result('inkStrokeLimit')
  if (pen > limits.pen) return result('inkPenLimit')
  if (total > limits.total) return result('inkTotalLimit')
  const records: string[] = []
  for (const s of strokes) {
    const tag = tags.find(k => inkTools[k] === s.tool), color = palette.indexOf(s.color)
    if (!tag || color < 0 || s.tool !== 'pen' && s.points.length !== 2) return result('inkInvalid')
    const values = s.points.flat().map(units)
    if (values.length !== s.points.length * 2 ||
        values.some(n => !Number.isInteger(n) || Math.abs(n) > limits.coordinate)) return result('inkInvalid')
    if (!values.some((n, i) => n !== values[i % 2])) return result('inkCollapsed')
    records.push(tag + color + '.' + values.join('.'))
  }
  const wire = records.length ? '&ink=' + records.join('~') : ''
  return result(header + wire.length > limits.characters ? 'inkCodeLimit' : undefined, wire)
}

/** Endpoints and turns are measured on the 25 cm lattice. The half-cell
 * tolerance applies to the entire replaced subpath. If we already need more
 * than 32 points, keep the full path and let eligibility explain the limit. */
function simplifyPen(source: Point[]): Point[] {
  const points: Point[] = []
  for (const [x, y] of source) {
    const a = units(x), b = units(y), prev = points.at(-1)
    if (!prev || a !== prev[0] || b !== prev[1]) points.push([a, b])
  }
  const keep = new Set([0, points.length - 1]), stack = [[0, points.length - 1]]
  while (stack.length && keep.size <= limits.pen) {
    const [left, right] = stack.pop()!
    if (right - left < 2) continue
    const [u, v] = points[left], dx = points[right][0] - u, dy = points[right][1] - v
    const length2 = dx * dx + dy * dy || 1
    let best = 0.25, pivot = -1, along = 0
    for (let i = left + 1; i < right; i++) {
      const x = points[i][0] - u, y = points[i][1] - v
      // Projections must advance in drawing order. Perpendicular error
      // alone loses a reversal that runs back over the same line.
      along = Math.max(along, Math.min(1, (x * dx + y * dy) / length2))
      const d = (x - along * dx) ** 2 + (y - along * dy) ** 2
      if (d > best) { pivot = i; best = d }
    }
    if (pivot >= 0) {
      keep.add(pivot)
      stack.push([left, pivot], [pivot, right])
    }
  }
  return points.filter((_, i) => keep.size > limits.pen || keep.has(i)).map(([x, y]) => [x * limits.cm, y * limits.cm])
}

export function simplifiedCopy(strokes: readonly Stroke[]): Stroke[] {
  return strokes.map(({ tool, color, points }) => ({
    tool, color, points: tool === 'pen' ? simplifyPen(points) : points.map(([x, y]) => [x, y]),
  }))
}

/** Only mounted with Output. Keep the independent disabled state of the host
 * Preview button (for example, when a filter edit is pending). */
export class InkControls {
  private include = input('view-ink')
  private copy = document.createElement('input')
  private choice = document.createElement('label')
  private note = document.createElement('p')
  private gate = document.createElement('fieldset')
  private revision = -1
  private round = -1
  private time = 0
  private key = ''

  constructor(private sketch: Sketch, signal: AbortSignal, private header: (time: number) => number, reset: () => void) {
    const button = el('view-create')
    this.choice.className = 'line'
    this.copy.type = 'checkbox'
    this.copy.id = 'view-simplify'
    this.choice.append(document.createElement('span'), this.copy)
    this.note.id = 'ink-usage'
    this.gate.className = 'ink-gate'
    button.before(this.note, this.choice, this.gate)
    this.gate.append(button)
    for (const node of [this.include, this.copy, button]) node.setAttribute('aria-describedby', this.note.id)
    this.include.addEventListener('change', () => { this.copy.checked = false; this.watch(this.time, this.round) }, { signal })
    this.copy.addEventListener('change', () => { reset(); this.watch(this.time, this.round) }, { signal })
  }

  watch(time: number, round: number) {
    if (el('review-output').hidden || el('review-panel').hidden) return
    this.time = time
    if (this.round !== round || this.revision !== this.sketch.revision) this.copy.checked = false
    this.round = round
    this.revision = this.sketch.revision
    let header = 0
    try { header = this.header(time) } catch { /* Output handles invalid scopes. */ }
    const key = [language, round, this.revision, header, this.include.checked, this.copy.checked].join()
    if (this.key === key) return
    this.key = key
    const status = this.sketch.eligibility(round, header, this.copy.checked)
    const { strokes, total, pen, rule, length } = status
    this.choice.hidden = !pen || !this.include.checked || strokes > limits.strokes
    this.choice.firstElementChild!.textContent = t('inkSimplify')
    this.note.textContent = [this.copy.checked && t('inkCopy'), t('inkCounts', number(strokes), number(pen), number(total)),
      t('inkPrecision'), rule && rule !== 'inkCodeLimit' ? t('inkMaxCode') : t('inkLength', number(length)),
      rule && t(rule)].filter(Boolean).join(' · ')
    this.gate.disabled = !!rule && this.include.checked
    this.note.classList.toggle('limit', this.gate.disabled)
  }

  snapshot(round: number) {
    const approved = this.round === round && this.revision === this.sketch.revision && this.copy.checked
    return this.sketch.snapshot(round, approved)
  }
}

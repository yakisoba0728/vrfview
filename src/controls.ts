import { defaultLayers } from './board.js'
import type { Board, Layer } from './board.js'
import { tools } from './drawing.js'
import type { Tool } from './drawing.js'
import { svg } from './glyphs.js'
import type { Icon } from './glyphs.js'
import { displayOptions, localized, t, translatePage } from './i18n.js'
import type { MessageKey } from './i18n.js'
import { speeds } from './playback.js'
import { el, input, select } from './ui.js'

// Both presets leave the analyst's heat layer and its applied query untouched.
const presets = {
  watch: { trail: 0, evidence: true, layers: {} },
  analyze: { trail: 3, evidence: true, layers: {
    guns: true, health: true, labels: true, shots: true, damage: true, cones: true, cells: true, targeting: true,
  } },
} as const

export function applyPreset(board: Board, preset: keyof typeof presets) {
  const settings = presets[preset]
  board.preset = preset
  board.layers = { ...defaultLayers(), ...settings.layers, heat: board.layers.heat }
  board.trail = settings.trail
  return settings.evidence
}

const utilityLayers = ['smoke', 'wall', 'ground', 'cells', 'trap'] as const
type Utility = typeof utilityLayers[number]
type Changes = Partial<Record<Layer, boolean>>

/** Restore just the area switches. Heat, icons and all other analysis settings stay independent. */
export class UtilityLayers {
  private prior?: { values: Changes, preset: Board['preset'] }
  private mixed?: Changes

  constructor(private board: Board, private sync: () => void, private unavailable: () => void) {}

  get canRestore() { return !!this.prior }
  clear() { this.prior = this.mixed = undefined }

  available(layer: Layer) {
    const { provenance: { layers }, review } = this.board.replay.data
    if (layer === 'wall' && review?.wallPaths?.length) return true
    if (layer === 'cells' && layers.patch && layers.patch !== 'unavailable') return true
    return !utilityLayers.includes(layer as Utility) || layers[layer] !== 'unavailable'
  }

  custom() {
    this.board.preset = 'custom'
    if (this.prior) this.prior.preset = 'custom'
  }

  edit(layer: Layer, value: boolean) {
    if (!this.available(layer)) return this.unavailable()
    if (layer === 'ground' || layer === 'cells') this.mixed = undefined
    if (!utilityLayers.includes(layer as Utility)) this.custom()
    this.change({ [layer]: value })
  }

  toggle(key: 's' | 'w' | 'g' | 't') {
    if (key !== 'g') {
      const layer = ({ s: 'smoke', w: 'wall', t: 'trap' } as const)[key]
      return this.edit(layer, !this.board.layers[layer])
    }
    const { ground, cells } = this.board.layers
    const change: Changes = {}
    if (this.available('ground')) change.ground = ground
    if (this.available('cells')) change.cells = cells
    if (!Object.keys(change).length) return this.unavailable()
    const on = !Object.values(change).some(Boolean)
    const mixed = this.mixed
    this.mixed = !mixed && ground !== cells ? change : undefined
    this.change(mixed ?? Object.fromEntries(Object.keys(change).map(k => [k, on])))
  }

  restore() {
    if (this.prior) this.change(this.prior.values)
  }

  private change(changes: Changes) {
    const { layers, preset } = this.board
    if (!this.prior && utilityLayers.some(k => k in changes)) {
      this.prior = { preset, values: Object.fromEntries(utilityLayers.map(k => [k, layers[k]])) }
    }
    Object.assign(layers, changes)
    this.board.preset = 'custom'
    const before = this.prior
    if (before && utilityLayers.every(k => before.values[k] === layers[k])) {
      this.board.preset = before.preset
      this.clear()
    }
    this.sync()
  }
}

const groups = {
  map: ['image', 'callouts', 'markers', 'corridors', 'grid', 'drawings'],
  players: ['players', 'labels', 'cones', 'health', 'guns', 'height', 'dead'],
  skills: ['ability', 'targeting', 'summon', 'smoke', 'wall', 'ground', 'cells', 'trap', 'blind', 'shots', 'damage', 'kills', 'spike'],
} as const satisfies Record<string, (keyof typeof displayOptions)[]>

const keys: [MessageKey, string[]][] = [
  ['shortcutSpeed', ['-', '=']], ['shortcutPlay', ['Space']], ['shortcutStep', ['[', ']']], ['shortcutJump', ['J', 'L']],
  ['jumpLive', ['V']], ['firstHit', ['F']], ['jumpPlant', ['P']], ['nextKill', ['K']], ['leadIn', ['B']], ['nextMarker', [',', '.']],
  ['nextUtility', ['U']], ['prevUtility', ['Shift', 'U']], ['laterPlant', ['Shift', 'P']],
  ['shortcutRound', ['←', '→']], ['shortcutFollow', ['1–9', '0']], ['shortcutReset', ['R']],
  ['toggleBookmark', ['M']],
  ['toggleSmokes', ['S']], ['toggleWalls', ['W']], ['toggleGround', ['G']], ['toggleTraps', ['T']],
  ['shortcutHeat', ['H']], ['shortcutUndo', ['Ctrl / ⌘', 'Z']], ['shortcutClose', ['Esc']], ['shortcutHelp', ['?']],
]

/** Keep Latin layouts and composition intact. Hangul on a physical letter key is the only fallback. */
export function shortcutKey({ key, code, isComposing }: Pick<KeyboardEvent, 'key' | 'code' | 'isComposing'>) {
  if (isComposing) return ''
  if (/^\p{Script=Hangul}$/u.test(key) && /^Key[A-Z]$/.test(code)) return code.slice(-1).toLowerCase()
  return key.toLowerCase()
}

export function initializeControls() {
  const enabled = input('single-keys')
  const bindings = Array.from(document.querySelectorAll<HTMLElement>('[aria-keyshortcuts]'),
    node => ({ node, keys: node.getAttribute('aria-keyshortcuts')! }))
  enabled.onchange = () => {
    for (const { node, keys } of bindings) {
      if (enabled.checked) node.setAttribute('aria-keyshortcuts', keys)
      else node.removeAttribute('aria-keyshortcuts')
    }
  }
  for (const item of document.querySelectorAll<HTMLElement>('[data-icon]')) item.innerHTML = svg(item.dataset.icon as Icon)
  select('speeds').replaceChildren(...speeds.map(n => new Option(n + '×', String(n))))
  const tool = (key: Tool | 'undo' | 'clear', hint: MessageKey) =>
    `<button ${key === 'undo' || key === 'clear' ? 'id' : 'data-tool'}="${key}" data-label="${key}" data-title="${hint}">
      ${svg(key)}<span data-i18n="${key}"></span></button>`
  el('tools').innerHTML = (Object.keys(tools) as Tool[]).map(k => tool(k, tools[k])).join('') +
    '<hr>' + tool('undo', 'undoHint') + tool('clear', 'clearHint')
  el('layer-options').innerHTML = (Object.keys(groups) as (keyof typeof groups)[]).map(group =>
    `<h3 data-i18n="${group}"></h3>` + groups[group].map(key =>
      `<label class="line"><span><span></span><small></small></span><input type="checkbox" data-layer="${key}"></label>`).join('')).join('')
  translateControls()
}

export function focusDrawingTool() {
  const selected = el('tools').querySelector<HTMLButtonElement>('[data-tool][aria-pressed="true"]')
  selected?.focus({ preventScroll: true })
  selected?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
}

export function translateControls() {
  translatePage()
  for (const button of el('tools').querySelectorAll('button')) button.setAttribute('aria-description', button.title)
  for (const option of select('trail').options) {
    if (!option.hasAttribute('data-i18n')) option.textContent = t('seconds', option.value)
  }
  for (const box of document.querySelectorAll<HTMLInputElement>('#layer-options [data-layer]')) {
    const [label, hint] = displayOptions[box.dataset.layer as keyof typeof displayOptions]
    const title = box.previousElementSibling!
    title.firstElementChild!.textContent = localized(label)
    title.lastElementChild!.textContent = localized(hint)
  }
  el('keys').replaceChildren(...keys.flatMap(([key, buttons]) => {
    const dt = document.createElement('dt'), dd = document.createElement('dd')
    dt.textContent = t(key)
    if (key !== 'shortcutUndo' && key !== 'shortcutClose') dt.dataset.single = ''
    for (const label of buttons) {
      const code = document.createElement('kbd')
      code.textContent = label
      dd.append(' ', code)
    }
    return [dt, dd]
  }))
}

const panels = { events: 'events', layers: 'display', map: 'more', heat: 'heatSettings', review: 'review', evidence: 'evidence' } as const
export type Panel = keyof typeof panels

export class Inspector {
  private root = el('inspector')
  private opener?: HTMLElement
  private current?: Panel

  constructor(private refresh: () => void) {}

  get open() { return !!this.current }

  close() {
    const trigger = this.opener
    this.show()
    trigger?.focus({ preventScroll: true })
  }

  localize() {
    el('panel-title').textContent = this.current ? t(panels[this.current]) : ''
  }

  show(which?: Panel, trigger?: HTMLElement) {
    if (trigger && this.current === which && !trigger.dataset.reviewAt) { this.close(); return }
    this.current = which
    // A nested tool can be opened from another panel which becomes hidden.
    if (!trigger?.closest('.panel')) this.opener = trigger
    this.root.hidden = !which
    this.localize()
    for (const node of document.querySelectorAll<HTMLElement>('.panel')) node.hidden = node.id !== which + '-panel'
    for (const node of document.querySelectorAll<HTMLElement>('[data-panel]')) {
      const selected = !!which && node.dataset.panel === which
      node.classList.toggle('active', selected)
      node.setAttribute('aria-expanded', String(selected))
    }
    if (which) el('workspace').scrollTop = 0
    if (trigger) el('close').focus({ preventScroll: true })
    this.refresh()
  }
}

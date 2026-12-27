/** Static UI translation and generated control groups. */
import type { Art } from './assets.js'
import { tools } from './drawing.js'
import type { Tool } from './drawing.js'
import { svg } from './glyphs.js'
import type { Icon } from './glyphs.js'
import { displayOptions, localized, t, translatePage } from './i18n.js'
import type { MessageKey } from './i18n.js'
import { slotKeys, slots } from './names.js'
import { speeds } from './playback.js'
import { el, escapeHTML as esc, image, select } from './ui.js'

const groups = {
  map: ['image', 'callouts', 'markers', 'corridors', 'grid', 'drawings'],
  players: ['players', 'labels', 'cones', 'health', 'guns', 'height', 'dead'],
  skills: ['ability', 'targeting', 'summon', 'smoke', 'wall', 'ground', 'cells', 'trap', 'blind', 'shots', 'damage', 'kills', 'spike'],
} as const satisfies Record<string, (keyof typeof displayOptions)[]>

const keys: [MessageKey, string[]][] = [
  ['shortcutPlay', ['Space']], ['shortcutStep', ['[', ']']], ['shortcutJump', ['J', 'L']],
  ['jumpLive', ['V']], ['firstHit', ['F']], ['jumpPlant', ['P']], ['nextKill', ['K']], ['leadIn', ['B']], ['nextMarker', [',', '.']],
  ['shortcutRound', ['←', '→']], ['shortcutFollow', ['1–9', '0']], ['shortcutReset', ['R']],
  ['shortcutHeat', ['H']], ['shortcutUndo', ['Ctrl / ⌘', 'Z']], ['shortcutClose', ['Esc']], ['shortcutHelp', ['?']],
]

function agentGuide(art: Art, selected?: string | null) {
  const panel = el<HTMLDetailsElement>('agent-guide'), picker = select('guide-agent'), body = el('agent-profile')
  const names = new Map<string, string>()
  for (const [key, agent] of art.profiles) names.set(agent.displayName, key)
  panel.hidden = !names.size
  const previous = selected ?? picker.value
  picker.replaceChildren(...Array.from(names, ([name, key]) => new Option(name, key)))
  if (art.profiles.has(previous)) picker.value = names.get(art.agent(previous)) ?? ''
  const render = () => {
    const key = picker.value, agent = art.profiles.get(key)
    if (!agent || !panel.open) { body.replaceChildren(); return }
    const { role, passive } = agent
    const row = (icon: string, label: string, description?: string, action?: string) =>
      `<div><div>${icon}</div><div><strong>${esc(label)}</strong>${action ? '<b>' + action + '</b>' : ''}
        ${description ? '<p>' + esc(description) + '</p>' : ''}</div></div>`
    const portrait = image(art.portraits.get(key), 'portrait', agent.displayName)
    const roleImage = role && image(art.roleIcons.get(key), 'role', role.displayName)
    const skills = slots.map(slot => {
      const ability = agent.abilities?.find(a => a.slot === slot)
      if (!ability) return ''
      const icon = image(art.abilities.get(key)?.get(slot)?.image, 'skill', ability.displayName)
      return row(icon, ability.displayName, ability.instructions ?? ability.description, slotKeys[slot])
    })
    if (passive) skills.push(row(image(art.passiveIcons.get(key), 'skill', passive.displayName), passive.displayName,
      passive.description, t('passive')))
    body.innerHTML = row(portrait, agent.displayName, agent.description,
      role ? (roleImage ?? '') + esc(role.displayName) : '') + skills.join('')
  }
  panel.ontoggle = picker.onchange = render
  render()
}

export function guide(art: Art, selected?: string | null) {
  agentGuide(art, selected)
  const smoke = Array.from(art.abilities.keys(), agent => art.skill({ t: 0, kind: 'smoke' }, agent)).find(skill => skill?.image)
  const sample = (kind: string, key: MessageKey, content = '') => `<div><span aria-hidden="true" class="sample ${kind}">${content}</span><p>${t(key)}</p></div>`
  el('legend').innerHTML = [
    sample('rings', 'legendTeams'), sample('cone', 'legendCone'),
    sample('smoke', 'legendSmoke', image(smoke?.image, 'skill', smoke?.name ?? '')),
    sample('timer', 'legendSpike', image(art.spike, 'spike', t('objective')) || 'S'),
    sample('kill-line', 'legendKill', '×'), sample('stats', 'legendBadges', '1vX'),
    sample('stats', 'legendBuy', t('full')), sample('tracer', 'legendCombat'), sample('stats', 'legendStats', 'K/D/A'),
  ].join('')
}

export function initializeControls() {
  for (const item of document.querySelectorAll<HTMLElement>('[data-icon]')) item.innerHTML = svg(item.dataset.icon as Icon)
  select('speeds').replaceChildren(...speeds.map(n => new Option(n + '×', String(n))))
  const tool = (key: Tool | 'undo' | 'clear', hint: MessageKey) =>
    `<button ${key === 'undo' || key === 'clear' ? 'id' : 'data-tool'}="${key}" data-title="${hint}">
      ${svg(key)}<span data-i18n="${key}"></span></button>`
  el('tools').innerHTML = (Object.keys(tools) as Tool[]).map(k => tool(k, tools[k])).join('') +
    '<hr>' + tool('undo', 'undoHint') + tool('clear', 'clearHint')
  el('layer-options').innerHTML = (Object.keys(groups) as (keyof typeof groups)[]).map(group =>
    `<h3 data-i18n="${group}"></h3>` + groups[group].map(key =>
      `<label class="line"><span><span></span><small></small></span><input type="checkbox" data-layer="${key}"></label>`).join('')).join('')
  translateControls()
}

export function translateControls() {
  translatePage()
  for (const option of select('trail').options) {
    if (!option.hasAttribute('data-i18n')) option.textContent = t('seconds', option.value)
  }
  for (const box of document.querySelectorAll<HTMLInputElement>('#layer-options [data-layer]')) {
    const [label, hint] = displayOptions[box.dataset.layer as keyof typeof displayOptions]
    const title = box.previousElementSibling!
    title.firstElementChild!.textContent = localized(label)
    title.lastElementChild!.textContent = localized(hint)
  }
  el('keys').innerHTML = keys.map(([key, buttons]) =>
    `<dt>${t(key)}</dt><dd>${buttons.map(s => '<kbd>' + s + '</kbd>').join(' ')}</dd>`).join('')
}

const panels = { events: 'events', layers: 'display', map: 'more', heat: 'heatSettings' } as const
export type Panel = keyof typeof panels

/** Keyboard and pointer users can open the same panel and return to its trigger. */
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
    if (trigger && this.current === which) { this.close(); return }
    this.current = which
    this.opener = trigger
    this.root.hidden = !which
    this.localize()
    for (const node of document.querySelectorAll<HTMLElement>('.panel')) node.hidden = node.id !== which + '-panel'
    for (const node of document.querySelectorAll<HTMLElement>('[data-panel]')) {
      const selected = !!which && node.dataset.panel === which
      node.classList.toggle('active', selected)
      node.setAttribute('aria-expanded', String(selected))
    }
    if (which === 'events') el('workspace').scrollTop = 0
    if (trigger) el('close').focus({ preventScroll: true })
    this.refresh()
  }
}

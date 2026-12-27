import type { Art } from './assets.js'
import { findAbility, findGear, findWeapon } from './catalog.js'
import type { AssetRecord } from './catalog.js'
import { equipmentInfo } from './descriptions.js'
import { number, t } from './i18n.js'
import type { MessageKey } from './i18n.js'
import { slotKeys, slots } from './names.js'
import { el, escapeHTML as esc, image, select } from './ui.js'

const sections = ['agent', 'equipment'] as const
function controls(key: typeof sections[number]) {
  return { panel: el<HTMLDetailsElement>(key + '-guide'), picker: select('guide-' + key), body: el(key + '-profile') }
}

export function clearGuide() {
  el('legend').replaceChildren()
  for (const section of sections) {
    const { panel, picker, body } = controls(section)
    panel.ontoggle = picker.onchange = null
    body.replaceChildren()
    picker.replaceChildren()
    panel.open = false
    panel.hidden = true
  }
}

function populate(section: typeof sections[number], names: Map<string, string>, profile: (key: string) => string, preferred?: string) {
  const { panel, picker, body } = controls(section)
  panel.hidden = !names.size
  const previous = preferred ?? picker.value
  picker.replaceChildren(...Array.from(names, ([name, key]) => new Option(name, key)))
  if (Array.from(names.values()).includes(previous)) picker.value = previous
  const render = () => { body.innerHTML = panel.open && picker.value ? profile(picker.value) : '' }
  panel.ontoggle = picker.onchange = render
  render()
}

function row(icon: string, label: string, description?: string, action?: string) {
  return `<div><div>${icon}</div><div><strong>${esc(label)}</strong>${action ? '<b>' + action + '</b>' : ''}
    ${description ? '<p>' + esc(description) + '</p>' : ''}</div></div>`
}

function agentGuide(art: Art, selected?: string | null) {
  const names = new Map<string, string>()
  for (const [key, agent] of art.profiles) names.set(agent.displayName, key)
  populate('agent', names, key => {
    const agent = art.profiles.get(key)!
    const { role, passive } = agent
    const portrait = image(art.portraits.get(key), 'portrait', agent.displayName)
    const roleImage = role && image(art.roleIcons.get(key), 'role', role.displayName)
    const skills = slots.map(slot => {
      const ability = findAbility(agent, slot)
      if (!ability) return ''
      const icon = image(art.abilities.get(key)?.get(slot)?.image, 'skill', ability.displayName)
      return row(icon, ability.displayName, ability.instructions ?? ability.description, slotKeys[slot])
    })
    if (passive) skills.push(row(image(art.passiveIcons.get(key), 'skill', passive.displayName), passive.displayName,
      passive.description, t('passive')))
    return row(portrait, agent.displayName, agent.description,
      role ? (roleImage ?? '') + esc(role.displayName) : '') + skills.join('')
  }, selected ? names.get(art.agent(selected)) : undefined)
}

export function damageTable(item: AssetRecord) {
  const ranges = item.weaponStats?.damageRanges, pellets = item.weaponStats?.shotgunPelletCount
  if (!ranges?.length) return ''
  const caption = pellets ? t('perPellet', pellets) : t('damageRanges')
  const labels = [t('rangeColumn'), t('headColumn'), t('bodyColumn'), t('legsColumn')]
  const rows = ranges.map(r => `<tr><th scope="row">${number(r.rangeStartMeters)}–${number(r.rangeEndMeters)} m</th>
    <td>${number(r.headDamage)}</td><td>${number(r.bodyDamage)}</td><td>${number(r.legDamage)}</td></tr>`)
  return `<table><caption>${esc(caption)}</caption><thead><tr>${labels.map(label =>
    '<th scope="col">' + esc(label) + '</th>').join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>`
}

function equipmentGuide(art: Art) {
  const names = new Map<string, string>()
  for (const [key, name] of art.weaponNames) if (findWeapon(art.weaponCatalog, key)?.weaponStats) names.set(name, key)
  for (const [key, name] of art.gearNames) names.set(name, key)
  populate('equipment', names, key => {
    const shield = art.gearNames.has(key)
    const item = shield ? findGear(art.gearCatalog, key) : findWeapon(art.weaponCatalog, key)
    if (!item) return ''
    const icon = image((shield ? art.gear : art.weapons).get(key), shield ? 'shield' : 'weapon', item.displayName)
    return row(icon, item.displayName, equipmentInfo(item)) + damageTable(item)
  })
}

export function guide(art: Art, selected?: string | null) {
  agentGuide(art, selected)
  equipmentGuide(art)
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

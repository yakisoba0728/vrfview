import type { Board } from './board.js'
import type { AssetRecord } from './catalog.js'
import { join, roundCaption } from './descriptions.js'
import { matchEconomy } from './economy.js'
import type { Economy, TeamBuy } from './economy.js'
import { clamp } from './geometry.js'
import { number, t } from './i18n.js'
import { side } from './model.js'
import type { Team } from './model.js'
import { timeText } from './playback.js'
import type { Frame } from './playback.js'
import { button, el, escapeHTML as esc, image } from './ui.js'

export class RoundStrip {
  private weapons?: AssetRecord[]
  private gear?: AssetRecord[]
  private prices: Economy[] = []
  private through = Infinity
  private last = ''
  private nodes: HTMLButtonElement[] = []
  private previewed?: HTMLElement

  constructor(private board: Board) {}

  build() {
    const { data, rounds } = this.board.replay
    const strip = el('strip')
    strip.replaceChildren()
    this.nodes = data.rounds.map((round, i) => {
      const { divider } = rounds[i]
      if (divider) strip.append(document.createElement('span'))
      const node = document.createElement('button')
      node.dataset.round = String(i)
      node.textContent = String(round.number)
      node.onpointerenter = () => this.preview(node)
      node.onpointermove = () => { if (this.previewed !== node) this.preview(node) }
      node.onfocus = () => { if (node.matches(':focus-visible')) this.preview(node) }
      node.onpointerleave = node.onblur = () => { if (this.previewed === node) this.hide() }
      strip.append(node)
      return node
    })
    strip.onscroll = () => this.hide()
    this.hide()
    this.invalidate()
  }

  private hide() {
    this.previewed = undefined
    el('round-tip').hidden = true
  }

  private preview(node: HTMLElement) {
    this.previewed = node
    const tip = el('round-tip'), rect = node.getBoundingClientRect()
    tip.hidden = false
    tip.textContent = node.getAttribute('aria-label') ?? ''
    tip.style.top = rect.bottom + 6 + 'px'
    tip.style.left = clamp(rect.x + rect.width / 2 - tip.offsetWidth / 2, 6, innerWidth - tip.offsetWidth - 6) + 'px'
  }

  reveal() {
    const strip = el('strip'), current = strip.querySelector<HTMLElement>('.current')
    if (!current || strip.scrollWidth <= strip.clientWidth) return
    const r = current.getBoundingClientRect(), rail = strip.getBoundingClientRect()
    if (r.left < rail.left || r.right > rail.right) strip.scrollLeft += r.left + (r.width - rail.width) / 2 - rail.left
  }

  private price(i: number, team: Team): TeamBuy | undefined {
    const price = this.prices[i][team]
    return price?.buy === 'pistol' && (this.board.replay.rounds[i].confirmedAt ?? 0) > this.through
      ? { ...price, buy: 'eco' } : price
  }

  private summary(i: number) {
    const { replay, info } = this.board, r = replay.data.rounds[i]
    const { score } = replay.rounds[i]
    const value = (team: Team) => {
      const price = this.price(i, team)
      const role = side(team, r)
      return t(role === 'unknown' ? team : role) + ' ' + (price ? join(price.buy && t(price.buy), number(price.total)) : '—')
    }
    const clutches = replay.analysis[i].clutches.map(c => join(info.name(c.p), t('clutch', c.against),
      c.won === undefined ? undefined : t(c.won ? 'won' : 'lost')))
    const economy = this.prices[i].Red || this.prices[i].Blue ? [value('Red'), value('Blue')].join('  /  ') : ''
    return [roundCaption(r), join(t('scoreAfter', score.Red, score.Blue), t('killCount', replay.kills[i].filter(e => replay.lives.credited.has(e)).length),
      t('roundLength', timeText(r.end - r.start))), economy, ...clutches].filter(Boolean).join('\n')
  }

  private budget(id: string, item: TeamBuy | undefined, show: boolean) {
    const node = el(id), { art } = this.board
    node.hidden = !show
    if (!show) { node.replaceChildren(); return }
    node.title = item ? join(t(item.basis === 'inventory' ? 'inventoryHelp' : 'equippedHelp'), t('buyHelp')) : t('unavailable')
    const icon = image(art.credits, 'credit', art.creditsName ?? t('credits'))
    node.innerHTML = `<span>${t(item?.basis === 'equipped' ? 'equipped' : 'loadout')}</span>
      <strong>${icon}${item ? number(item.total) : '—'}</strong>
      <b title="${esc(t('buyType'))}">${item?.buy ? t(item.buy) : '—'}</b>`
  }

  invalidate() { this.last = '' }

  update(frame: Frame) {
    const { replay, art, hideResults } = this.board, { index, round } = frame
    this.through = hideResults ? index - Number(frame.phase !== 'POST-ROUND') : Infinity
    const buying = hideResults && round.live !== undefined && frame.t < round.live
    const key = [index, this.through, buying].join()
    if (this.last === key) return
    this.last = key
    for (const [id, label] of [['round-buy', 'buyThisRound'], ['round-trades', 'tradesThisRound']] as const) {
      const node = button(id)
      node.title = t(label, round.number)
      node.setAttribute('aria-label', node.title)
    }
    if (this.weapons !== art.weaponCatalog || this.gear !== art.gearCatalog) {
      this.weapons = art.weaponCatalog
      this.gear = art.gearCatalog
      this.prices = matchEconomy(replay.data, this.weapons, this.gear, replay.rounds)
    }
    for (const [i, node] of this.nodes.entries()) {
      const r = replay.data.rounds[i], current = i === index
      const hidden = i > this.through
      const { divider, confirmedAt } = replay.rounds[i]
      if (divider) {
        const line = node.previousElementSibling as HTMLElement
        const label = (confirmedAt ?? 0) > this.through ? 'switch' : divider
        line.hidden = hidden
        line.className = hidden ? '' : label === 'switch' ? 'break' : 'overtime'
        line.title = hidden ? '' : t(label)
        line.textContent = hidden || label === 'switch' ? '' : t(label === 'halftime' ? 'halfLabel' : 'overtime')
      }
      const caption = hidden ? t('round', r.number) : this.summary(i)
      node.className = 'round ' + (hidden ? 'unknown' : side(r.winner, r)) + (current ? ' current' : '')
      node.dataset.winner = hidden ? '' : r.winner ?? ''
      node.setAttribute('aria-label', caption)
      node.title = join(caption, t('jumpRound'))
      node.setAttribute('aria-current', String(current))
    }
    const a = this.price(index, 'Red'), b = this.price(index, 'Blue')
    const red = round.attack !== 'Blue', show = !buying && !!(a || b)
    this.budget('attack-buy', red ? a : b, show)
    this.budget('defend-buy', red ? b : a, show)
    button('previous').disabled = index === 0
    button('next').disabled = index + 1 === this.nodes.length
    this.reveal()
    if (this.previewed) this.preview(this.previewed)
  }
}

import type { Board } from './board.js'
import { badgeText, headshot, join, lifeStatus, skillHint } from './descriptions.js'
import { clamp } from './geometry.js'
import { language, number, t } from './i18n.js'
import { side } from './model.js'
import { labelFor } from './names.js'
import { timeText } from './playback.js'
import type { Frame, PlayerFrame } from './playback.js'
import { button, el, escapeHTML as esc, image, setText } from './ui.js'

function extraHealth(p: PlayerFrame) {
  return p.deadAt === undefined && p.overheal && p.overheal > 0 ? t('overheal') + ' +' + Math.ceil(p.overheal) : ''
}

function reserve(p: PlayerFrame) {
  return p.deadAt === undefined && p.regenPool != null ? t('regenPool') + ' ' + Math.ceil(p.regenPool) : ''
}

function ammunition(p: PlayerFrame) {
  if (p.deadAt !== undefined || p.magazineAmmo == null && p.reserveAmmo == null) return ''
  return (p.magazineAmmo ?? '–') + (p.reserveAmmo == null ? '' : '/' + p.reserveAmmo)
}

export class Roster {
  readonly hotkeys: number[]
  private readonly counts: boolean
  private rosterKey = ''
  private cards = new Map<number, { node: HTMLButtonElement, html: string }>()
  private feedHTML = ''

  constructor(private board: Board) {
    const { players, provenance, rounds } = board.replay.data
    this.counts = provenance.roster !== 'actors' && !!provenance.layers.kill && provenance.layers.kill !== 'unavailable'
    const opening = rounds[0].attack
    this.hotkeys = players.slice().sort((a, b) => Number(b.team === opening) - Number(a.team === opening)).map(p => p.id)
  }

  private kda(player: PlayerFrame) {
    return [this.counts ? player.kills : '–', this.counts ? player.deaths : '–', player.assists ?? '–'].join('/')
  }

  invalidate() { this.rosterKey = '' }

  private playerCard(player: PlayerFrame) {
    const { art, follow, info } = this.board
    const { id, hp, armor, armorType, ult, credits } = player
    const label = info.name(id), dead = player.deadAt !== undefined, selected = follow === id
    const key = player.agent ?? ''
    const role = art.roles.get(key) ?? (player.role && labelFor('roles', player.role, language))
    const agent = key ? art.agent(key) : '—'
    const profile = art.profiles.get(key)
    const portrait = image(art.cardPortrait(key, selected), 'portrait', agent)
    const accent = art.accents.get(key)
    const hotkey = this.hotkeys.indexOf(id)
    const held = info.equipped(player)
    const life = lifeStatus(player)
    const ammo = !life && ammunition(player), loading = !dead && !life && player.reloading
    const gunHint = join(held.hint, loading && t('reloading'), ammo && player.magazineAmmo != null &&
      t('magazineAmmo') + ' ' + player.magazineAmmo, ammo && player.reserveAmmo != null && t('reserveAmmo') + ' ' + player.reserveAmmo)
    const shield = armorType ? art.armor(armorType) : t('armor')
    const shieldHint = armorType === null && armor === 0 ? t('noShield') :
      join(armorType ? info.shieldHint(armorType) : shield, armor == null && t('noArmorBalance'), reserve(player))
    const hpHint = join(t('hp'), extraHealth(player))
    const ultimate = art.abilities.get(key)?.get('Ultimate')
    const status = dead ? '' : player.ultimateActive ? t('ultActive') : player.ultReady ? t('ultReady') : ''
    const ultHint = join(ultimate && skillHint(ultimate), t('ult') + ' ' + (ult ?? '–'), status)
    const hint = join(selected ? t('unfollow') : t('followHint', label), agent, role, life || held.name, ammo,
      loading && t('reloading'), extraHealth(player), reserve(player), player.blind && t('blind'), player.carrier && t('carried'))
    // Replacing the button would drop focus during playback.
    let card = this.cards.get(id)
    if (!card) {
      card = { node: document.createElement('button'), html: '' }
      card.node.dataset.player = String(id)
      this.cards.set(id, card)
    }
    card.node.className = 'player' + (dead ? ' dead' : '') + (selected ? ' selected' : '')
    card.node.setAttribute('aria-pressed', String(selected))
    card.node.title = hint
    card.node.style.setProperty('--agent', accent ?? 'var(--team)')
    card.node.classList.toggle('last-alive', !!player.clutch)
    const html = `<span class="badge" title="${esc(join(agent, profile?.description))}">${portrait || esc((key ? agent : label).slice(0, 2))}
        ${player.carrier ? '<span class="carrying" title="' + t('carried') + '">' + (info.spike() || 'S') + '</span>' : ''}
        ${hotkey >= 0 && hotkey < 10 ? '<b>' + (hotkey + 1) % 10 + '</b>' : ''}</span>
      <span class="player-top"><strong>${esc(label)}</strong>
        <span class="agent">${image(art.roleIcons.get(key), 'role', role ?? '', join(role, profile?.role?.description))}${esc(agent)}</span>
      </span>
      <span class="ult${status ? ' charged' : ''}${status && player.ultimateActive ? ' running' : ''}" aria-label="${esc(ultHint)}" title="${esc(ultHint)}">
        ${image(ultimate?.image, 'ult', ultimate?.name ?? '', ultHint) || 'X'}<b>${ult ?? '–'}</b></span>
      <span class="player-line">
        ${life ? image(ultimate?.image, 'ability', ultimate?.name ?? '', ultHint) : image(held.image, held.type, held.name ?? '', gunHint)}<span class="gun-name${loading || life ? ' loading' : ''}" title="${esc(life || gunHint)}">${esc(life || (loading ? t('reloading') : held.name ?? '–'))}</span>
        ${ammo ? '<span class="ammo" title="' + esc(gunHint) + '">' + esc(ammo) + '</span>' : ''}
        <span class="credits" title="${t('credits')}">${image(art.credits, 'credit', art.creditsName ?? t('credits')) || '₡'} ${credits === undefined ? '–' : number(credits)}</span>
      </span>
      <span class="vitals">
        <span class="hp${(hp ?? 100) < 40 ? ' low' : ''}" title="${t('hp')}"><i style="width:${dead ? 0 : clamp(hp ?? 0, 0, 100)}%"></i></span>
        <b title="${esc(hpHint)}">${dead ? t('eliminated') : hp === undefined ? '–' : Math.ceil(hp)}${extraHealth(player) ? '<em>+' + Math.ceil(player.overheal!) + '</em>' : ''}</b>
        <span class="armor" title="${esc(shieldHint)}">
          ${(armorType && image(art.gear.get(armorType), 'gear', shield, shieldHint)) || esc(shield)}
          ${dead || armor == null ? '–' : Math.ceil(armor)}
        </span>
        ${player.clutch ? '<b class="clutch" title="' + t('clutch', player.clutch) + '">1v' + player.clutch + '</b>' : ''}
        <span class="kda" title="${t('kda')}"><small>K/D/A</small> ${this.kda(player)}</span>
      </span>`
    if (card.html !== html) card.node.innerHTML = card.html = html
    return card.node
  }

  update(frame: Frame) {
    const key = [this.board.follow, frame.index, frame.aliveKnown, ...frame.players.flatMap(p =>
      [p.hp, p.overheal, p.armor, p.armorType, p.regenPool, p.credits, p.ult, p.ultReady, p.ultimateActive, p.weapon, p.equippedSlot, p.kills, p.deaths,
        p.magazineAmmo, p.reserveAmmo, p.reloading, p.assists, p.deadAt, p.temporary, p.carrier, p.blind, p.clutch, p.roundDamage,
        p.roundKills, !!p.pose, p.armorType === null]), this.board.selectedEvent && this.board.replay.killIndex.get(this.board.selectedEvent),
      ...frame.feed.map(e => this.board.replay.killIndex.get(e))].join(',')
    if (key === this.rosterKey) return
    this.rosterKey = key
    const sets: PlayerFrame[][] = [[], []]
    const actors = this.board.replay.data.provenance.roster === 'actors'
    const assignedTeams = frame.players.every(p => p.team)
    const known = !!frame.round.attack && assignedTeams
    for (const p of frame.players) {
      const group = known ? Number(side(p.team, frame.round) === 'defend') :
        p.team ? Number(p.team === 'Blue') : Number(sets[0].length > sets[1].length)
      sets[group].push(p)
    }
    for (const [index, key] of ['attack', 'defend'].entries()) {
      const list = sets[index]
      const assigned = list.length > 0 && list.every(p => p.team)
      const title = known ? t(index ? 'defenders' : 'attackers') : assigned ? t(index ? 'Blue' : 'Red') : t('tracks')
      setText(key + '-title', title)
      const count = list.filter(p => actors ? p.pose : p.deadAt === undefined).length
      const team = known ? t(index ? 'defend' : 'attack') : assigned ? title : t('paths')
      const stable = list[0]?.team
      const name = known && stable ? t(stable) : ''
      // An unassigned path can belong to either team, regardless of the column used to display it.
      const certain = frame.aliveKnown && assignedTeams && assigned
      const status = actors ? t('activeTracks', count) : certain ? t('alive', count, list.length) : t('aliveUnknown')
      const live = actors ? (assigned ? status : number(count)) : certain ? count + '/' + list.length : '—'
      setText(key + '-alive', status)
      setText(key + '-role', team)
      setText(key + '-count', live)
      el(key + '-count').title = join(name || title, status)
      setText('compact-' + key, join(team, live))
      button('compact-' + key).title = join(t('viewRoster'), name, title, status)
      const players = el(key + '-players')
      const cards = list.map(p => this.playerCard(p))
      if (players.children.length !== cards.length || cards.some((node, i) => players.children[i] !== node)) {
        players.replaceChildren(...cards)
      }
    }
    this.feed(frame)
    this.focus(frame)
  }

  private feed(frame: Frame) {
    const { replay, info, selectedEvent } = this.board
    const name = (id?: number) => `<span class="${side(info.players.get(id ?? 0)?.team, frame.round)}">${esc(info.name(id))}</span>`
    const kill = (event: Frame['feed'][number], compact: boolean) => {
      const title = esc(join(t('seekKill'), info.detail(event)))
      const kind = compact ? 'compact-kill' : 'feed-item'
      const badge = info.badges(event)
      const tag = badgeText(info.tags(event), true).at(-1)
      return `<button class="${kind}${event === selectedEvent ? ' chosen' : ''}" data-time="${event.t}"
          data-kill="${replay.killIndex.get(event)}" title="${title}" aria-label="${title}">
        <time>${timeText(event.t - frame.round.start)}${tag && !compact ? '<small>' + esc(tag) + '</small>' : ''}</time>${name(event.p)}
        <span class="kill-weapon">${info.icon(event) || '→'}${headshot(event) ? '<b title="' + t('headshot') + '">HS</b>' : ''}</span>
        ${name(event.target)}${compact ? badge : ''}</button>`
    }
    const feed = frame.feed.map(e => kill(e, false)).join('') || '<div class="empty">' + t('noKills') + '</div>'
    if (this.feedHTML === feed) return
    const list = el('feed')
    const focus = document.activeElement instanceof HTMLElement && list.contains(document.activeElement) ?
      document.activeElement.dataset.kill : undefined
    const top = list.scrollTop
    const anchor = top > 1 && list.querySelector<HTMLElement>('.feed-item')?.dataset.kill
    list.innerHTML = this.feedHTML = feed
    if (focus) list.querySelector<HTMLElement>('[data-kill="' + focus + '"]')?.focus({ preventScroll: true })
    const row = anchor && list.querySelector<HTMLElement>('[data-kill="' + anchor + '"]')
    list.scrollTop = row ? top + row.offsetHeight * Array.from(list.children).indexOf(row) : 0
    el('compact-feed').innerHTML = frame.feed.slice(0, 2).map(e => kill(e, true)).join('') || esc(t('noKills'))
  }

  private focus(frame: Frame) {
    const { art, info, follow } = this.board
    const p = frame.players.find(p => p.id === follow), pill = el('following')
    pill.hidden = !p
    if (!p) { pill.replaceChildren(); return }
    const title = p.deadAt === undefined ? t('following', info.name(p.id)) : t('deathLocation', info.name(p.id))
    const agent = p.agent && art.agent(p.agent), gun = info.equipped(p).name ?? '—'
    const hp = p.deadAt !== undefined ? t('eliminated') : t('hp') + ' ' + (p.hp === undefined ? '—' : Math.ceil(p.hp))
    const shield = t('armor') + ' ' + (p.armor == null || p.deadAt !== undefined ? '—' : Math.ceil(p.armor))
    const stats = join('K/D/A ' + this.kda(p),
      t('roundKills', this.counts ? p.roundKills : '—'), t('roundDamage', p.roundDamage === undefined ? '—' : Math.round(p.roundDamage)))
    const life = lifeStatus(p)
    const details = join(agent, life || gun, !life && ammunition(p), p.deadAt === undefined && !life && p.reloading && t('reloading'),
      hp, extraHealth(p), shield, reserve(p))
    pill.title = join(title, details, stats, t('unfollow'))
    pill.setAttribute('aria-label', pill.title)
    pill.innerHTML = `<span class="focus-info"><b>${esc(join(title, !p.pose && !p.deathPosition && t('noPosition'), p.clutch && t('clutch', p.clutch)))}</b>
        <span>${esc(details)}</span><span>${esc(stats)}</span></span><strong>${t('unfollow')}</strong>`
  }
}

import { palette } from './board.js'
import type { Board } from './board.js'
import { details } from './details.js'
import { clamp } from './geometry.js'
import { svg } from './glyphs.js'
import { language, number, outcomeName, phaseName, playerLabel, roundResult, t } from './i18n.js'
import { side } from './model.js'
import type { Player, ReplayEvent, Round, Side } from './model.js'
import { labelFor, slotKeys } from './names.js'
import { objective, timeText, upperBound, utility } from './playback.js'
import type { Frame, PlayerFrame } from './playback.js'
import { active, el, escapeHTML as esc, image, input, select, setText } from './ui.js'

const join = (...parts: unknown[]) => parts.filter(Boolean).join(' · ')

function roundCaption(r: Round) {
  const winner = side(r.winner, r)
  const result = winner === 'unknown' ? t('winnerUnknown') : t('winner', t(winner))
  return join(t('round', r.number), result + (r.result ? ' (' + roundResult(r) + ')' : ''))
}

export class Hud {
  private lastRound = -1
  private rosterKey = ''
  private cards = new Map<number, { node: HTMLButtonElement, html: string }>()
  private feedHTML = ''
  private objectiveKey = ''
  private logIndex = -1
  private logFilter = 'all'
  private logDirty = true
  private logNodes: HTMLButtonElement[] = []
  private logTimes: { t: number }[] = []
  private nearLog = -1
  private players: Map<number, Player>
  private timeline = el<HTMLCanvasElement>('timeline')
  private markerEvents: ReplayEvent[] = []
  private scale = 0
  hotkeys: number[] = []

  constructor(private board: Board) {
    this.players = new Map(board.replay.data.players.map(player => [player.id, player]))
    this.localize()
  }

  localize() {
    const { data } = this.board.replay, p = data.provenance
    const partial = ['valplay', 'jsonl'].includes(p.source)
    setText('source', partial ? t('partialReplay') : p.source === 'synthetic' ? t('demo') : p.build?.split('-').at(-1) ?? '')
    el('source').classList.toggle('demo', p.source === 'synthetic')
    el('strip').innerHTML = data.rounds.map((r, i) => {
      const winning = side(r.winner, r)
      const swap = i > 0 && r.attack && data.rounds[i - 1].attack && r.attack !== data.rounds[i - 1].attack
      const caption = esc(join(roundCaption(r), t('jumpRound')))
      const divider = i === 24 ? '<span class="overtime">' + t('overtime') + '</span>' :
        swap && i < 24 ? '<span class="break" title="' + t('switch') + '"></span>' : ''
      return divider + `<button class="round ${winning}" data-round="${i}" aria-label="${caption}" title="${caption}">${r.number}</button>`
    }).join('')
    select('event-round').replaceChildren(...data.rounds.map((r, i) => new Option(t('round', r.number), String(i))))
    select('event-round').value = String(Math.max(0, this.logIndex))
    select('heat-who').replaceChildren(new Option(t('both'), 'all'), new Option(t('attack'), 'attack'),
      new Option(t('defend'), 'defend'), ...data.players.map(p => new Option(this.name(p.id), String(p.id))))
    select('heat-who').value = String(this.board.heat.who)
    el('provenance').innerHTML = details(p)
    this.lastRound = -1
    this.invalidate()
  }

  invalidate() {
    this.rosterKey = this.objectiveKey = ''
    this.logDirty = true
  }

  private name(id?: number) {
    const player = id && this.players.get(id)
    return player ? playerLabel(player.label, this.board.replay.data.provenance.redacted) : t('unknown')
  }

  private description(e: ReplayEvent) {
    const who = this.name(e.p), art = this.board.art
    const weapon = e.weapon && art.weapon(e.weapon)
    if (e.kind === 'kill' || e.kind === 'damage') {
      const hit = e.kind === 'damage' && e.amount !== undefined ? t('damageAmount', Math.round(e.amount)) : t(e.kind)
      return join(hit, who + ' → ' + this.name(e.target), weapon, e.head && t('headshot'), e.wallbang && t('wallbang'), e.lethal && t('lethal'))
    }
    if (e.kind === 'shot') return join(t('shot'), who, weapon, e.burst !== undefined && t('burst', e.burst), e.ammo !== undefined && t('ammo', e.ammo))
    if (e.kind === 'defusing' && e.active === false) return t('defuseStop')
    const skill = art.skill(e, this.players.get(e.p ?? 0)?.agent)
    const actor = e.kind === 'blind' && e.target ? who + ' → ' + this.name(e.target) : e.p ? who : e.effectAgent && art.agent(e.effectAgent)
    const action = t(e.kind)
    const ability = skill && skill.name + ' (' + slotKeys[skill.slot] + ')'
    return join(skill?.name === action ? '' : action, ability, e.site && t('site', e.site), actor, e.outcome && outcomeName(e.outcome))
  }

  private eventImage(e: ReplayEvent) {
    const { art } = this.board
    if (e.weapon) return image(art.weapons.get(e.weapon), 'weapon', art.weapon(e.weapon))
    if (objective.has(e.kind)) return image(art.spike, 'spike', t('objective'))
    const skill = art.skill(e, this.players.get(e.p ?? 0)?.agent)
    if (skill) return image(skill.image, 'skill', skill.name)
    return ''
  }

  filter(mode: string, index: number, keepScroll = false) {
    const scroll = keepScroll ? el('log').scrollTop : 0
    this.logFilter = mode
    this.logIndex = index
    this.logDirty = false
    const { replay } = this.board, round = replay.data.rounds[index]
    document.querySelectorAll<HTMLElement>('[data-filter]').forEach(b => active(b, b.dataset.filter === mode))
    this.logTimes = []
    const option = (time: number, description: string, icon: string, who: Side, base = round.start) => {
      this.logTimes.push({ t: time })
      const exact = mode === 'combat' ? '.' + String((time - base) % 1000).padStart(3, '0') : ''
      return `<button class="log-row ${who}" data-time="${time}" title="${t('jumpEvent')}">
        <time>${timeText(time - base)}${exact}</time><span class="event-icon">${icon}</span><span>${esc(description)}</span></button>`
    }
    select('event-round').value = String(index)
    el('log').innerHTML = (mode === 'rounds' ? replay.data.rounds.map(r =>
      option(r.start, roundCaption(r), '', side(r.winner, r), 0)) :
      replay.events[index].filter(e => {
        if (mode === 'kill') return e.kind === 'kill'
        if (mode === 'combat') return e.kind === 'damage' || e.kind === 'shot'
        if (mode === 'spike') return objective.has(e.kind)
        // Individual patch writes update the geometry of an existing effect.
        if (mode === 'utility') return (e.kind !== 'patch' && utility.has(e.kind)) || e.kind === 'ability' || e.kind === 'ultimate'
        return !['fuse', 'progress', 'shot', 'damage', 'patch'].includes(e.kind)
      }).map(e => option(e.t, this.description(e), this.eventImage(e), side(this.players.get(e.p ?? 0)?.team, round)))).join('') ||
      '<div class="empty">' + t('noEvents') + '</div>'
    this.logNodes = Array.from(el('log').querySelectorAll<HTMLButtonElement>('[data-time]'))
    this.nearLog = -1
    el('log').scrollTop = scroll
  }

  private log(frame: Frame) {
    if (el('events-panel').hidden || el('inspector').hidden) return
    if (this.logDirty) this.filter(this.logFilter, this.logIndex, true)
    const index = upperBound(this.logTimes, frame.t) - 1
    if (this.nearLog === index) return
    const first = Math.max(0, Math.min(this.nearLog, index))
    const last = Math.max(this.nearLog, index)
    this.nearLog = index
    for (let i = first; i <= last; i++) {
      const node = this.logNodes[i]
      node.classList.toggle('past', i <= index)
      node.classList.toggle('now', i === index)
    }
  }

  private playerCard(player: PlayerFrame) {
    const { art, follow } = this.board
    const { id, hp, weapon, armor, armorType, ult, credits } = player
    const label = this.name(id), dead = player.deadAt !== undefined, selected = follow === id
    const key = player.agent ?? ''
    const role = art.roles.get(key) ?? (player.role && labelFor('roles', player.role, language))
    const agent = key ? art.agent(key) : '—'
    const portrait = image(art.portraits.get(key), 'portrait', agent)
    const hotkey = this.hotkeys.indexOf(id)
    const gun = weapon ? art.weapon(weapon) : t('noWeapon')
    const shield = armorType ? art.armor(armorType) : t('armor')
    const ultimate = art.abilities.get(key)?.get('Ultimate')
    const status = player.ultimateActive ? t('ultActive') : player.ultReady ? t('ultReady') : ''
    const ultHint = join(ultimate?.name, t('ult') + ' ' + (ult ?? '–'), status)
    const hint = join(selected ? t('unfollow') : t('followHint', label), agent, role, gun, player.blind && t('blind'), player.carrier && t('carried'))
    // Keep the button itself alive while playback updates the values under a pointer or keyboard focus.
    let card = this.cards.get(id)
    if (!card) {
      card = { node: document.createElement('button'), html: '' }
      card.node.dataset.player = String(id)
      this.cards.set(id, card)
    }
    card.node.className = 'player' + (dead ? ' dead' : '') + (selected ? ' selected' : '')
    card.node.setAttribute('aria-pressed', String(selected))
    card.node.title = hint
    const html = `<span class="badge">${portrait || esc((key ? agent : label).slice(0, 2))}
        ${hotkey >= 0 && hotkey < 10 ? '<b>' + (hotkey + 1) % 10 + '</b>' : ''}</span>
      <span class="player-top"><strong>${esc(label)}</strong>
        <span class="agent">${image(art.roleIcons.get(key), 'role', role ?? '')}${esc(agent)}</span>
      </span>
      <span class="ult${status ? ' charged' : ''}${player.ultimateActive ? ' running' : ''}" title="${esc(ultHint)}">
        ${image(ultimate?.image, 'ult', ultimate?.name ?? '') || 'X'}<b>${ult ?? '–'}</b></span>
      <span class="player-line">
        ${weapon ? image(art.weapons.get(weapon), 'weapon', gun) : ''}<span class="gun-name" title="${esc(gun)}">${esc(weapon ? gun : '–')}</span>
        ${player.carrier ? image(art.spike, 'spike', t('carried')) : ''}
        <span class="credits" title="${t('credits')}">₡ ${credits === undefined ? '–' : number(credits)}</span>
      </span>
      <span class="vitals">
        <span class="hp${(hp ?? 100) < 40 ? ' low' : ''}" title="${t('hp')}"><i style="width:${dead ? 0 : clamp(hp ?? 0, 0, 100)}%"></i></span>
        <b title="${t('hp')}">${dead ? t('eliminated') : hp === undefined ? '–' : Math.ceil(hp)}</b>
        <span class="armor" title="${esc(join(shield, armor == null && t('noArmorBalance')))}">
          ${(armorType && image(art.gear.get(armorType), 'gear', shield)) || esc(shield)}
          ${dead || armor == null ? '–' : Math.ceil(armor)}
        </span>
        <span class="kda" title="${t('kda')}"><small>K/D/A</small> ${player.kills}/${player.deaths}/${player.assists ?? '–'}</span>
      </span>`
    if (card.html !== html) card.node.innerHTML = card.html = html
    return card.node
  }

  private rosters(frame: Frame) {
    const key = [this.board.follow, frame.index, ...frame.players.flatMap(p =>
      [p.hp, p.armor, p.armorType, p.credits, p.ult, p.ultReady, p.ultimateActive, p.weapon, p.kills, p.deaths,
        p.assists, p.deadAt, p.carrier, p.blind]), ...frame.feed.map(e => e.t)].join(',')
    if (key === this.rosterKey) return
    this.rosterKey = key
    const sets: PlayerFrame[][] = [[], []]
    const actors = this.board.replay.data.provenance.roster === 'actors'
    const known = !!frame.round.attack && frame.players.every(p => p.team)
    for (const p of frame.players) {
      const group = known ? Number(side(p.team, frame.round) === 'defend') :
        p.team ? Number(p.team === 'Blue') : Number(sets[0].length > sets[1].length)
      sets[group].push(p)
    }
    this.hotkeys = sets.flat().map(p => p.id)
    for (const [index, key] of ['attack', 'defend'].entries()) {
      const list = sets[index]
      setText(key + '-title', known ? t(index ? 'defenders' : 'attackers') :
        list.every(p => p.team) ? t(index ? 'Blue' : 'Red') : t('tracks'))
      setText(key + '-alive', actors ? t('activeTracks', list.length) :
        t('alive', list.filter(p => p.deadAt === undefined).length, list.length))
      const players = el(key + '-players')
      const cards = list.map(p => this.playerCard(p))
      if (players.children.length !== cards.length || cards.some((node, i) => players.children[i] !== node)) {
        players.replaceChildren(...cards)
      }
    }
    const name = (id?: number) => `<span class="${side(this.players.get(id ?? 0)?.team, frame.round)}">${esc(this.name(id))}</span>`
    const feed = frame.feed.map(e => {
      const title = esc(join(t('seekKill'), this.description(e)))
      return `<button class="feed-item" data-time="${e.t}" title="${title}" aria-label="${title}">
        <time>${timeText(e.t - frame.round.start)}</time>${name(e.p)}
        <span class="kill-weapon">${this.eventImage(e) || '→'}${e.head ? '<b title="' + t('headshot') + '">HS</b>' : ''}</span>
        ${name(e.target)}</button>`
    }).join('') || '<div class="empty">' + t('noKills') + '</div>'
    if (this.feedHTML !== feed) {
      const list = el('feed')
      list.innerHTML = this.feedHTML = feed
      list.scrollTop = 0
    }
    const follow = frame.players.find(p => p.id === this.board.follow)
    el('following').hidden = !follow
    if (follow) el('following').innerHTML = svg('follow', 15) + '<span>' + esc(t('following', this.name(follow.id))) + '</span>' +
      '<strong>' + t('release') + '</strong>' + svg('close', 14)
  }

  private objective(frame: Frame) {
    const s = frame.spike
    const heading = !s ? t('noSpike') : t(s.status)
    const detail = s?.carrier ? this.name(s.carrier) : s?.site ? t('site', s.site) : ''
    const counting = frame.phase === 'POST-PLANT' && (s?.status === 'planted' || s?.status === 'defusing')
    const note = counting && s.seconds !== undefined ? join(detail, t('remaining', (frame.clock / 1000).toFixed(1))) : detail
    const actor = s?.defuser ? t(s.status === 'defusing' ? 'defuserActive' : 'defuser', this.name(s.defuser)) :
      s?.planter ? t('planter', this.name(s.planter)) : ''
    const duration = counting ? s.duration : undefined
    const key = [heading, Boolean(note), actor, duration].join()
    if (key !== this.objectiveKey) {
      this.objectiveKey = key
      const emblem = image(this.board.art.spike, 'spike', t('objective'))
      el('objective').innerHTML = `<strong>${emblem}${esc(heading)}</strong>${note ? '<span id="objective-note"></span>' : ''}
        ${duration ? '<div class="fuse"><i id="fuse-meter"></i></div>' : ''}${actor ? '<span class="operator">' + esc(actor) + '</span>' : ''}`
    }
    if (note) setText('objective-note', note)
    if (duration) el('fuse-meter').style.width = clamp(frame.clock / (duration * 10), 0, 100) + '%'
  }

  revealRound() {
    const strip = el('strip')
    if (strip.scrollWidth <= strip.clientWidth) return
    strip.querySelector('.current')?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }

  update(frame: Frame) {
    const { round: r, index, score, phase } = frame
    if (index !== this.lastRound) {
      if (this.lastRound >= 0 || this.logIndex < 0) this.logIndex = index
      this.lastRound = index
      this.markerEvents = this.board.replay.events[index].filter(e => ['kill', 'plant', 'defuse', 'explode', 'ultimate'].includes(e.kind))
      this.logDirty = true
      input('seek').min = String(r.start)
      input('seek').max = String(r.end)
      setText('round-number', 'R' + r.number)
      setText('total', timeText(r.end - r.start))
      for (const node of document.querySelectorAll<HTMLElement>('[data-round]')) {
        const current = Number(node.dataset.round) === index
        node.classList.toggle('current', current)
        node.setAttribute('aria-current', String(current))
      }
      this.revealRound()
    }
    setText('attack-score', r.attack ? String(score[r.attack]).padStart(2, '0') : '–')
    setText('defend-score', r.attack ? String(score[r.attack === 'Red' ? 'Blue' : 'Red']).padStart(2, '0') : '–')
    setText('phase', phaseName(phase))
    setText('clock', timeText(frame.clock))
    const clock = el('clock')
    const clockHint = phase === 'POST-PLANT' ? t(frame.spike?.seconds === undefined ? 'afterPlant' : 'spikeCountdown') :
      phase === 'BUY' ? t('buyCountdown') : phase === 'POST-ROUND' ? t('roundEndCountdown') : t('roundElapsed')
    if (clock.title !== clockHint) clock.title = clockHint
    clock.parentElement!.classList.toggle('post', phase === 'POST-PLANT')
    setText('elapsed', timeText(frame.t - r.start))
    input('seek').value = String(frame.t)
    input('seek').setAttribute('aria-valuetext', join(t('round', r.number), timeText(frame.t - r.start)))
    const { camera, art, layers } = this.board
    const mapName = art.mapName ?? labelFor('maps', this.board.replay.data.map.name, language)
    if (el('map-name').textContent !== mapName) {
      setText('map-name', mapName)
      document.title = mapName + ' · vrfview'
    }
    const map = layers.image && (this.board.custom ? t('local') : art.map ? t('minimap') : '')
    setText('map-mode', map || t(layers.corridors ? 'inferred' : 'world'))
    el('heat-legend').hidden = !layers.heat
    if (layers.heat) {
      const { heat, heatCount } = this.board
      const count = t(heat.mode === 'positions' ? 'samples' : heat.mode === 'kills' ? 'killCount' : 'deathCount', number(heatCount))
      const scope = heat.all ? t('match') : 'R' + r.number
      const who = typeof heat.who === 'number' ? this.name(heat.who) : heat.who === 'all' ? '' : t(heat.who)
      setText('heat-count', join(who, scope, count))
    }
    if (this.scale !== camera.scale) {
      this.scale = camera.scale
      const length = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000].find(n => camera.scale * n >= 38) ?? 10000
      const bar = el('scale')
      bar.querySelector('span')!.style.width = (length * camera.scale).toFixed(1) + 'px'
      bar.querySelector('b')!.textContent = length / 100 + ' m'
    }
    this.rosters(frame)
    this.objective(frame)
    this.log(frame)
    this.paintTimeline(frame)
  }

  private paintTimeline(frame: Frame) {
    const canvas = this.timeline
    const dpr = Math.min(3, devicePixelRatio || 1)
    const w = canvas.clientWidth, h = canvas.clientHeight
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr)
    }
    const ctx = canvas.getContext('2d')!
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, w, h)
    const r = frame.round, mid = Math.round(h / 2)
    const x = (t: number) => 5 + (w - 10) * clamp((t - r.start) / (r.end - r.start), 0, 1)
    const band = (t: number, tint: string) => {
      ctx.fillStyle = tint
      ctx.fillRect(x(t), mid - 4, w - 5 - x(t), 8)
    }
    band(r.start, '#35404e')
    if (r.live !== undefined) band(r.live, '#3d596a')
    const plant = this.markerEvents.find(e => e.kind === 'plant')
    if (plant) band(plant.t, '#725b31')
    if (r.post !== undefined) band(r.post, '#343c4b')
    ctx.fillStyle = '#83ebd75e'; ctx.fillRect(5, mid - 4, x(frame.t) - 5, 8)
    ctx.fillStyle = '#647581'
    const step = Math.max(5000, Math.ceil((r.end - r.start) / 200000) * 1000)
    for (let t = r.start; t < r.end; t += step) ctx.fillRect(x(t), mid + 7, 1, 3)
    for (const e of this.markerEvents) {
      const pos = x(e.t)
      ctx.save(); ctx.translate(pos, mid)
      if (e.kind === 'kill') {
        ctx.fillStyle = palette[side(this.players.get(e.p ?? 0)?.team, r)]
        ctx.fillRect(-1, -10, 2, 15)
        ctx.beginPath(); ctx.arc(0, -10, 2.5, 0, Math.PI * 2); ctx.fill()
      } else {
        const art = this.board.art
        const icon = e.kind === 'ultimate' ? art.skill(e, this.players.get(e.p ?? 0)?.agent)?.image : art.spike
        ctx.fillStyle = e.kind === 'defuse' ? palette.defend : e.kind === 'ultimate' ? '#c1aeff' : '#ffda78'
        ctx.fillRect(-1, -5, 2, 13)
        if (icon) ctx.drawImage(icon, -6, 6, 12, 12)
      }
      ctx.restore()
    }
    ctx.fillStyle = '#e7fff9'; ctx.fillRect(x(frame.t) - 1, mid - 15, 2, 30)
    ctx.beginPath(); ctx.arc(x(frame.t), mid, 5, 0, 2 * Math.PI); ctx.fill()
  }

  tooltip(clientX: number, frame: Frame) {
    const rect = this.timeline.getBoundingClientRect()
    const x = clamp(clientX - rect.left, 0, rect.width)
    const msPerPixel = (frame.round.end - frame.round.start) / Math.max(1, rect.width - 10)
    const t = clamp(frame.round.start + (x - 5) * msPerPixel, frame.round.start, frame.round.end)
    const i = upperBound(this.markerEvents, t)
    const before = this.markerEvents[i - 1], after = this.markerEvents[i]
    const nearest = !after || before && t - before.t < after.t - t ? before : after
    const event = nearest && Math.abs(nearest.t - t) <= 10 * msPerPixel ? nearest : undefined
    const tip = el('tip')
    tip.hidden = false
    tip.textContent = timeText((event?.t ?? t) - frame.round.start) + (event ? ' · ' + this.description(event) : '')
    tip.style.left = clamp(x, tip.offsetWidth / 2 + 8 - rect.left,
      innerWidth - rect.left - tip.offsetWidth / 2 - 8) + 'px'
  }
}

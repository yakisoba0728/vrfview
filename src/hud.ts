import { palette } from './board.js'
import type { Board } from './board.js'
import { clamp } from './geometry.js'
import { roleIcon, svg } from './glyphs.js'
import type { Icon } from './glyphs.js'
import { side } from './model.js'
import type { Player, ReplayEvent, Round, Side } from './model.js'
import { objective, timeText, upperBound, utility } from './playback.js'
import type { Frame, PlayerFrame } from './playback.js'

export function el<T extends HTMLElement = HTMLElement>(id: string) {
  const node = document.getElementById(id)
  if (!node) throw new Error('Missing control ' + id)
  return node as T
}
export const button = (id: string) => el<HTMLButtonElement>(id)
export const input = (id: string) => el<HTMLInputElement>(id)
export const select = (id: string) => el<HTMLSelectElement>(id)
export function active(node: HTMLElement, value: boolean) {
  node.classList.toggle('active', value)
  node.setAttribute('aria-pressed', String(value))
}
export const escapeHTML = (value: unknown) => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')
const esc = escapeHTML
export const label = (v: string) => v.charAt(0).toUpperCase() + v.slice(1).replaceAll('_', ' ')
export const explanation = {
  grid: 'World grid in centimetres', markers: 'Median spawns and observed plant sites',
  smoke: 'Dashed circles use a nominal radius where only the center is known',
  cells: 'Observed hulls and estimated cellular nodes, not guaranteed damage areas',
  height: 'Position relative to median elevation', heat: 'Count samples or events',
}
function outcome(r: Round): Icon {
  if (r.result === 'elimination') return 'elim'
  if (r.result === 'defuse') return 'shield'
  if (r.result === 'time_expired') return 'clock'
  if (r.result?.includes('detonat')) return 'burst'
  return 'unknown'
}

function iconFor(e: ReplayEvent): Icon {
  if (e.kind === 'kill') return 'kill'
  if (e.kind === 'shot') return 'gun'
  if (objective.has(e.kind)) return 'spike'
  if (e.kind === 'smoke') return 'circle'
  if (e.kind === 'revive') return 'plus'
  return 'burst'
}

const setText = (id: string, value: string) => {
  const node = el(id)
  if (node.textContent !== value) node.textContent = value
}

export class Hud {
  private lastRound = -1
  private rosterKey = ''
  private logIndex = -1
  private logFilter = 'all'
  private logNodes: HTMLButtonElement[] = []
  private logTimes: { t: number }[] = []
  private nearLog = -1
  private players: Map<number, Player>
  private events: ReplayEvent[] = []
  private timeline = el<HTMLCanvasElement>('timeline')
  private markerEvents: ReplayEvent[] = []
  private scale = 0
  hotkeys: number[] = []

  constructor(private board: Board) {
    const { data } = board.replay, p = data.provenance
    this.players = new Map(data.players.map(player => [player.id, player]))
    const partial = ['valplay', 'jsonl'].includes(p.source)
    setText('map-name', data.map.name)
    setText('source', partial ? p.source + ' · Partial' : p.source === 'synthetic' ? 'Synthetic · Demo' : p.build?.split('-').at(-1) ?? 'vrfkit')
    el('source').parentElement!.classList.toggle('partial', partial)
    el('strip').innerHTML = data.rounds.map((r, i) => {
      const winning = side(r.winner, r)
      const swap = i > 0 && r.attack && data.rounds[i - 1].attack && r.attack !== data.rounds[i - 1].attack
      const caption = 'Round ' + r.number + ' · ' + (winning === 'unknown' ? 'Winner unavailable' : winning) + ' · ' + (r.result ?? 'result unavailable')
      const divider = i === 24 ? '<span class="overtime">OT</span>' : swap && i < 24 ? '<span class="break"></span>' : ''
      return divider + `<button class="round ${winning}" data-round="${i}" aria-label="${esc(caption)}" title="${esc(caption)}">${r.number}${svg(outcome(r), 12)}</button>`
    }).join('')
    select('event-round').innerHTML = data.rounds.map((r, i) => `<option value="${i}">Round ${r.number}</option>`).join('')
    select('heat-who').innerHTML = '<option value="all">Both teams</option><option value="attack">Attack</option><option value="defend">Defense</option>' +
      data.players.map(p => `<option value="${p.id}">${esc(p.label)}</option>`).join('')
    el('provenance').innerHTML = [
      ['Source', p.source], ['Build', p.build ?? 'Unavailable'], ['vrfkit', p.vrfkitVersion ?? 'Unavailable'],
      ['Identity', p.redacted ? 'Anonymous' : 'Private labels'], ['Movement', p.sampleHz ? p.sampleHz + ' Hz bins' : 'Source timestamps'],
    ].map(([k, v]) => `<div class="metric">${k}<b>${esc(v)}</b></div>`).join('') +
      p.notes.map(note => `<p>${esc(note)}</p>`).join('') +
      '<p>Corridors, elevation and spawn markers are estimated from movement. Dashed area effects have a display radius only. Health and armor show the latest observed values. Missing figures use a dash.</p>' +
      '<h3>Available layers</h3>' +
      Object.entries(p.layers).map(([k, v]) => `<div class="metric">${esc(label(k))}<b class="${v}">${v} ${p.counts[k]?.toLocaleString() ?? ''}</b></div>`).join('') +
      '<h3>Diagnostics</h3>' + Object.entries(p.diagnostics).map(([k, v]) =>
        `<div class="metric">${esc(k)}<b>${v.toLocaleString()}</b></div>`).join('') +
      `<details><summary>Source manifest and extractor counters</summary><pre>${esc(JSON.stringify(p, null, 2))}</pre></details>`
    this.filter('all', 0)
  }

  private name(id?: number) {
    return id === undefined ? 'Unknown' : this.players.get(id)?.label ?? 'Unknown'
  }

  private description(e: ReplayEvent) {
    const who = this.name(e.p)
    if (e.kind === 'kill' || e.kind === 'damage') {
      const hit = e.amount === undefined ? 'Hit' : e.amount + ' damage'
      return [e.kind === 'damage' && hit, who + ' → ' + this.name(e.target), e.weapon, e.head && 'Headshot',
        e.wallbang && 'Wallbang', e.lethal && 'Lethal'].filter(Boolean).join(' · ')
    }
    if (e.kind === 'shot') {
      return ['Shot', who, e.weapon, e.burst !== undefined && 'Burst ' + e.burst,
        e.ammo !== undefined && e.ammo + ' ammo'].filter(Boolean).join(' · ')
    }
    if (e.kind === 'ability' && e.slot !== undefined) return 'Ability slot ' + e.slot + ' · ' + who
    if (e.kind === 'plant') return 'Planted' + (e.site ? ' at ' + e.site : '') + (e.p ? ' · ' + this.name(e.p) : '')
    if (e.kind === 'defusing' && e.active === false) return 'Defuse stopped'
    if (e.outcome) return [label(e.kind), e.p ? this.name(e.p) : '', label(e.outcome)].filter(Boolean).join(' · ')
    if (e.kind === 'ultimate') return 'Ultimate marker · ' + this.name(e.p)
    if (e.kind === 'blind') return 'Blind · ' + this.name(e.target ?? e.p)
    return label(e.kind) + (e.p ? ' · ' + this.name(e.p) : '')
  }

  filter(mode: string, index: number) {
    this.logFilter = mode
    this.logIndex = index
    const { replay } = this.board, round = replay.data.rounds[index]
    const events = replay.events[index]
    document.querySelectorAll<HTMLElement>('[data-filter]').forEach(b => active(b, b.dataset.filter === mode))
    this.logTimes = []
    const option = (t: number, description: string, ico: Icon, who: Side = 'unknown', base = round.start) => {
      this.logTimes.push({ t })
      const exact = mode === 'combat' ? '.' + String((t - base) % 1000).padStart(3, '0') : ''
      return `<button class="log-row ${who}" data-time="${t}"><time>${timeText(t - base)}${exact}</time>${svg(ico, 14)}${esc(description)}</button>`
    }
    select('event-round').value = String(index)
    el('log').innerHTML = (mode === 'rounds' ? replay.data.rounds.map(r =>
      option(r.start, `Round ${r.number} · ${r.result ? label(r.result) : 'Result unavailable'}`, outcome(r), side(r.winner, r), 0)) :
      events.filter(e => {
        if (mode === 'kill') return e.kind === 'kill'
        if (mode === 'combat') return e.kind === 'damage' || e.kind === 'shot'
        if (mode === 'spike') return objective.has(e.kind)
        if (mode === 'utility') return utility.has(e.kind) || e.kind === 'ability' || e.kind === 'ultimate'
        return !['fuse', 'progress', 'shot', 'damage', 'patch'].includes(e.kind)
      }).map(e => option(e.t, this.description(e), iconFor(e), side(this.players.get(e.p ?? 0)?.team, round)))).join('') ||
      '<div class="empty">No matching events recorded.</div>'
    this.logNodes = Array.from(el('log').querySelectorAll<HTMLButtonElement>('[data-time]'))
    this.nearLog = -1
    el('log').scrollTop = 0
  }

  private log(frame: Frame) {
    if (el('events-panel').hidden || el('inspector').hidden) return
    if (this.logIndex < 0) this.filter(this.logFilter, frame.index)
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
    const { label, id, hp, weapon, armor, armorType, ult, credits } = player
    const dead = player.deadAt !== undefined
    const role = player.role || (player.agent && art.roles.get(player.agent)) || undefined
    const image = player.agent && art.portraits.get(player.agent)
    const agent = player.agent && art.names.get(player.agent) || player.agent || '—'
    const hotkey = this.hotkeys.indexOf(id)
    const gun = weapon && art.weapons.get(weapon)
    const gunIcon = gun ? `<img class="weapon-image" src="${esc(gun.src)}" alt="">` : ''
    return `<button data-player="${id}" class="player${dead ? ' dead' : ''}${follow === id ? ' selected' : ''}"
      aria-pressed="${follow === id}" title="Follow ${esc(label)} · ${esc(agent)} · ${esc(role ?? 'Unknown role')} · ${esc(weapon ?? 'Weapon unavailable')}">
      <span class="badge">${image ? `<img src="${esc(image.src)}" alt="">` : svg(dead ? 'kill' : roleIcon(role), 21)}
        ${hotkey >= 0 && hotkey < 10 ? `<b>${(hotkey + 1) % 10}</b>` : ''}</span>
      <span class="player-body">
        <span class="player-top"><strong>${esc(label)}</strong><span>${esc(agent)}</span>
          ${player.carrier ? '<i class="carry">' + svg('spike', 14) + '</i>' : ''}
          ${player.blind ? '<i class="flash">' + svg('burst', 12) + '</i>' : ''}
          <small>${player.kills}/${player.deaths}/${player.assists ?? '–'}</small></span>
        <span class="player-line">${gunIcon}<span class="gun-name">${esc(dead ? 'Eliminated' : weapon ?? '—')}</span>
          <span class="credits">¤ ${credits?.toLocaleString('en-US') ?? '–'}</span></span>
        <span class="vitals"><span class="hp"><i style="width:${dead ? 0 : clamp(hp ?? 0, 0, 100)}%"></i></span>
          <b>${dead ? '×' : hp === undefined ? '–' : Math.ceil(hp)}</b>
          <span class="armor" title="${armorType ?? 'Unknown'} armor">${svg('shield', 11)}${dead ? '–' : armor == null ?
            armorType?.[0] ?? '–' : Math.ceil(armor)}</span>
          <span class="ult">◆ ${ult ?? '–'}</span></span>
      </span>
    </button>`
  }

  invalidate() { this.rosterKey = '' }
  private rosters(frame: Frame) {
    const key = [this.board.follow, frame.index, ...frame.players.flatMap(p =>
      [p.hp, p.armor, p.armorType, p.credits, p.ult, p.weapon, p.kills, p.deaths, p.assists, p.deadAt, p.carrier, p.blind])].join(',')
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
      const list = sets[index], label = index ? 'Defenders' : 'Attackers'
      setText(key + '-title', known ? label : list.every(p => p.team) ? (index ? 'Blue' : 'Red') : 'Actors')
      setText(key + '-alive', actors ? list.length + ' tracks' : list.filter(p => p.deadAt === undefined).length + '/' + list.length)
      el(key + '-players').innerHTML = list.map(p => this.playerCard(p)).join('')
    }
    const name = (id?: number) => `<span class="${side(this.players.get(id ?? 0)?.team, frame.round)}">${esc(this.name(id))}</span>`
    el('feed').innerHTML = frame.feed.map(e => {
      const icon = e.weapon && this.board.art.weapons.get(e.weapon)
      return `<button class="feed-item" data-time="${e.t}" title="${esc(this.description(e))}">
        <time>${timeText(e.t - frame.round.start)}</time>${name(e.p)}
        ${icon ? `<img src="${esc(icon.src)}" alt="${esc(e.weapon)}">` : svg('gun', 19)}${name(e.target)}</button>`
    }).join('') || '<div class="empty">No eliminations yet</div>'
    const follow = frame.players.find(p => p.id === this.board.follow)
    el('following').hidden = !follow
    if (follow) el('following').innerHTML = svg('follow', 14) + esc(follow.label) + svg('close', 12)
  }

  private objectiveKey = ''
  private objective(frame: Frame) {
    const s = frame.spike
    const heading = !s ? 'Spike' : s.status === 'planting' ? 'Plant in progress' :
      s.status === 'defusing' ? 'Defuse in progress' : 'Spike ' + s.status
    const detail = s?.carrier ? this.name(s.carrier) : s?.site ? 'Site ' + s.site : ''
    const counting = frame.phase === 'POST-PLANT' && (s?.status === 'planted' || s?.status === 'defusing')
    const note = !s ? 'No ownership reported' : counting && s.seconds !== undefined ?
      [detail, (frame.clock / 1000).toFixed(1) + 's remaining'].filter(Boolean).join(' · ') : detail
    const actor = s?.defuser ? 'Defuser · ' + this.name(s.defuser) : s?.planter ? 'Planter · ' + this.name(s.planter) : ''
    const key = [heading, note, actor].join()
    if (key === this.objectiveKey) return
    this.objectiveKey = key
    const meter = counting && s.duration ? `<div class="fuse"><i style="width:${clamp(frame.clock / (s.duration * 10), 0, 100)}%"></i></div>` : ''
    el('objective').innerHTML = `<strong>${svg('spike', 17)}${esc(heading)}</strong><span>${esc(note)}</span>
      ${meter}${actor ? '<span class="operator">' + esc(actor) + '</span>' : ''}`
  }

  update(frame: Frame) {
    const { round: r, index, score, phase } = frame
    if (index !== this.lastRound) {
      this.lastRound = index
      this.events = this.board.replay.events[index]
      this.markerEvents = this.events.filter(e => ['kill', 'plant', 'defuse', 'explode'].includes(e.kind))
      this.filter(this.logFilter, index)
      input('seek').min = String(r.start)
      input('seek').max = String(r.end)
      setText('round-number', 'R' + r.number)
      setText('total', timeText(r.end - r.start))
      const jumps = this.board.replay.data.rounds.slice(0, index + 1)
        .filter((r, i, arr) => i && r.attack && arr[i - 1].attack && r.attack !== arr[i - 1].attack).length
      setText('half', index >= 24 ? 'OVERTIME' : !r.attack ? 'REPLAY' : jumps > 0 ? '2ND HALF' : '1ST HALF')
      for (const node of document.querySelectorAll<HTMLElement>('[data-round]')) {
        const current = Number(node.dataset.round) === index
        node.classList.toggle('current', current)
        node.setAttribute('aria-current', String(current))
        if (current && el('strip').scrollWidth > el('strip').clientWidth) node.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      }
    }
    setText('attack-score', r.attack ? String(score[r.attack]).padStart(2, '0') : '–')
    setText('defend-score', r.attack ? String(score[r.attack === 'Red' ? 'Blue' : 'Red']).padStart(2, '0') : '–')
    setText('phase', phase)
    setText('clock', timeText(frame.clock))
    el('clock').parentElement!.classList.toggle('post', phase === 'POST-PLANT')
    setText('elapsed', timeText(frame.t - r.start))
    input('seek').value = String(frame.t)
    const { camera, art, layers } = this.board
    setText('map-name', art.mapName ?? this.board.replay.data.map.name)
    const map = layers.image && (this.board.custom ? 'Local map' : art.map ? 'Minimap' : '')
    setText('map-mode', (map || (layers.corridors ? 'Inferred terrain' : 'World view')) + (layers.heat ? ' · Heat' : ''))
    el('heat-legend').hidden = !layers.heat
    if (layers.heat) {
      const { heat, heatCount } = this.board
      const unit = heat.mode === 'positions' ? 'samples' : heat.mode
      const scope = heat.all ? 'Match' : 'R' + r.number
      const who = typeof heat.who === 'number' ? this.name(heat.who) : heat.who === 'all' ? '' : label(heat.who)
      setText('heat-count', [who, scope, heatCount.toLocaleString('en-US') + ' ' + unit].filter(Boolean).join(' · '))
    }
    if (this.scale !== camera.scale) {
      this.scale = camera.scale
      const length = [100, 200, 500, 1000, 2000, 5000, 10000].find(n => camera.scale * n >= 38) ?? 10000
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
        ctx.rotate(Math.PI / 4)
        ctx.fillStyle = e.kind === 'defuse' ? palette.defend : '#ffda78'; ctx.fillRect(-5, -5, 10, 10)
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
    tip.style.left = clamp(x, tip.offsetWidth / 2, rect.width - tip.offsetWidth / 2) + 'px'
  }
}

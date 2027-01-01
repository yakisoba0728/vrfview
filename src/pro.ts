import type { Board } from './board.js'
import { crosshairSVG } from './crosshair.js'
import { CrosshairPreview, drawer } from './pro-crosshair.js'
import { Orbit } from './isometric.js'
import { lifeStatus } from './descriptions.js'
import { t } from './i18n.js'
import { side } from './model.js'
import { color } from './paint.js'
import type { Frame } from './playback.js'
import { Overlay } from './pro-overlay.js'
import type { Scope } from './pro-overlay.js'
import { ScoreIndex } from './pro-stats.js'
import { label } from './pro-strings.js'
import type { ProKey } from './pro-strings.js'
import { VideoSync } from './pro-vod.js'
import { lastAt, preciseTime } from './time.js'
import type { Transport } from './transport.js'
import { active, button, el, select, setText } from './ui.js'

const headers = [
  ['player', ''], ['kda', 'K/D/A'], ['adr', 'ADR'], ['fb', 'FB'], ['pd', 'P/D'], ['hits', 'VAL HS%'], ['kills', 'CS2 HS%'],
] as const
const percent = (n?: number) => n === undefined ? '—' : n + '%'

class Scoreboard {
  private index: ScoreIndex
  private previews = new Map<number, import('./crosshair.js').Crosshair | undefined>()
  private rows = new Map<number, HTMLButtonElement>()

  constructor(private board: Board, focus: (id: number) => void) {
    this.index = new ScoreIndex(board.replay)
    for (const p of board.replay.data.players) {
      const row = document.createElement('button')
      row.onclick = () => focus(p.id)
      row.className = 'score-row'
      for (let i = 0; i < headers.length + 1; i++) row.append(document.createElement('span'))
      row.children[0].append(document.createElement('i'), document.createElement('b'))
      el('score-rows').append(row)
      this.rows.set(p.id, row)
    }
  }

  watch(frame: Frame) {
    setText('score-clock', 'R' + frame.round.number + ' · ' + preciseTime(frame.t - frame.round.start))
    const { board } = this
    for (const p of frame.players) {
      const row = this.rows.get(p.id)!
      const history = board.info.players.get(p.id)?.crosshairUpdates
      const profile = history && lastAt(history, frame.t)
      if (this.previews.get(p.id) !== profile) {
        this.previews.set(p.id, profile)
        row.children[0].firstElementChild!.innerHTML = profile ? crosshairSVG(profile, true) : ''
      }
      const s = this.index.at(frame, p)
      const status = p.death ? t('eliminated') : lifeStatus(p) || label(frame.aliveKnown ? 'alive' : 'unknown')
      const weapon = p.weapon ? board.art.weapon(p.weapon) : p.equippedSlot ? t('ability') : '—'
      const armor = [p.armorType && board.art.armor(p.armorType), p.armor ?? ''].filter(v => v !== '' && v != null).join(' ')
      const values = [board.info.name(p.id), [s.kills, s.deaths, s.assists].join('/'), String(s.adr ?? '—'),
        String(s.first), s.plants + '/' + s.defuses, percent(s.valorant), percent(s.cs2),
        status + '  ·  ' + weapon + ' / ' + (armor || '—')]
      for (const [i, value] of values.entries()) {
        const target = i ? row.children[i] : row.children[0].lastElementChild!
        if (target.textContent !== value) target.textContent = value
      }
      const role = color(side(p.team, frame.round))
      if (row.style.getPropertyValue('--role') !== role) row.style.setProperty('--role', role)
      row.classList.toggle('dead', !!p.death)
      if (row.getAttribute('aria-pressed') !== String(p.id === board.follow)) active(row, p.id === board.follow)
    }
  }
}

export class ProTools {
  private bar = document.createElement('nav')
  private split = document.createElement('aside')
  private overlay = new Overlay()
  private scores?: Scoreboard
  private video: VideoSync
  private aim: CrosshairPreview
  private orbit?: Orbit
  private hint = document.createElement('span')

  constructor(private board: Board, transport: Transport, private refresh: () => void,
              private focus: (id: number) => void, private height: () => void, private closeInspector: () => void) {
    if (!document.getElementById('pro-style')) {
      const link = document.createElement('link')
      link.id = 'pro-style'
      link.rel = 'stylesheet'
      link.href = new URL('./pro.css', import.meta.url).href
      document.head.append(link)
    }
    this.bar.id = 'pro-bar'
    this.bar.hidden = true
    this.bar.innerHTML = `
      <button id="view-3d" data-pro="view3d" data-tip="orbit" aria-pressed="false"></button>
      <button id="sight" data-pro="sight" data-tip="sightHint"></button>
      <select id="sight-scope">
        <option value="all" data-pro="all"></option><option value="selected" data-pro="selected"></option>
        <option value="attack" data-pro="attack"></option><option value="defend" data-pro="defend"></option>
      </select>
      <button id="sound-rings" data-pro="rings" data-tip="ringsHint"></button>
      <button id="elevation" data-pro="height" data-tip="heightHint"></button>
      <button id="scoreboard" data-pro="score" data-tip="scoreHint" aria-controls="score-panel"></button>
      <button id="crosshair" data-pro="crosshair" aria-controls="crosshair-panel" aria-expanded="false"></button>
      <button id="vod" data-pro="vod" aria-controls="vod-panel"></button>`
    this.split.id = 'pro-split'
    this.split.hidden = true
    this.split.innerHTML = `
      ${drawer}
      <section id="score-panel" hidden>
        <h2><span data-pro="score"></span><output id="score-clock"></output></h2>
        <div class="score-row score-columns">${headers.map(([key, text]) =>
          `<span data-tip="${key}" ${text ? '' : 'data-pro="player"'}>${text}</span>`).join('')}</div>
        <div id="score-rows"></div>
        <p data-pro="gear"></p><p data-pro="hits"></p><p data-pro="kills"></p>
      </section>
      <section id="vod-panel" hidden>
        <h2><span data-pro="vod"></span><output id="vod-anchor"></output></h2>
        <video id="vod-video" controls playsinline preload="metadata" disableRemotePlayback hidden></video>
        <input hidden type="file" accept=".mp4,.webm" id="vod-file">
        <p id="vod-status" role="status"></p>
        <div><button id="vod-open" data-pro="pick"></button><button id="vod-sync" class="primary"></button>
        <button id="vod-clear" data-pro="clear"></button></div>
        <div><output id="vod-offset"></output>${[-1000, -100, 100, 1000].map(n => `<button data-nudge="${n}"></button>`).join('')}</div>
      </section>`
    button('pro').setAttribute('aria-controls', this.bar.id)
    el('workspace').before(this.bar)
    el('workspace').append(this.split)
    this.hint.id = 'orbit-hint'
    this.hint.dataset.tip = 'arcs'
    this.hint.hidden = true
    el('stage').append(this.hint)
    board.overlays.push(this.hint)
    button('view-3d').onclick = () => this.view(!board.camera.orbit)
    this.video = new VideoSync(transport)
    this.aim = new CrosshairPreview(board, () => {
      if (this.bar.hidden) this.toggle()
      if (el('crosshair-panel').hidden) this.panel('crosshair')
    })
    button('crosshair').onclick = () => this.panel('crosshair')
    button('sight').onclick = () => { this.overlay.sight = !this.overlay.sight; this.update() }
    select('sight-scope').onchange = () => {
      this.overlay.scope = select('sight-scope').value as Scope
      this.overlay.sight = true
      this.update()
    }
    button('sound-rings').onclick = () => { this.overlay.sound = !this.overlay.sound; this.update() }
    button('elevation').onclick = this.height
    button('scoreboard').onclick = () => this.panel('score')
    button('vod').onclick = () => this.panel('vod')
    this.localize()
  }

  localize() {
    button('vod').title = label('local')
    this.bar.ariaLabel = t('proTools')
    select('sight-scope').ariaLabel = label('scope')
    el('vod-video').ariaLabel = label('vod')
    for (const node of document.querySelectorAll<HTMLElement>('[data-pro], [data-tip]')) {
      if (node.dataset.pro) node.textContent = label(node.dataset.pro as ProKey)
      if (node.dataset.tip) node.title = label(node.dataset.tip as ProKey)
    }
    this.video.status()
    this.aim.localize()
  }

  private view(on: boolean) {
    const { camera, terrain, replay } = this.board
    if (on && !this.orbit) {
      let low = terrain.middleZ, high = low
      replay.forEachPosition((_p, _r, _x, _y, z) => {
        // Ignore extreme off-map fall/death samples for fitting only.
        if (Math.abs(z - terrain.middleZ) <= 3000) {
          low = Math.min(low, z)
          high = Math.max(high, z)
        }
      })
      const b = camera.bounds
      const clearance = Math.min(1400, .07 * Math.max(b.maxX - b.minX, b.maxY - b.minY))
      this.orbit = new Orbit(low - clearance, high)
    }
    camera.orbit = on ? this.orbit : undefined
    this.hint.hidden = !on
    active(button('view-3d'), on)
    this.board.canvas.classList.toggle('orbit', on)
    this.update()
  }

  toggle(file?: File) {
    this.bar.hidden = !file && !this.bar.hidden
    this.board.pro = this.bar.hidden ? undefined : this.overlay
    button('pro').setAttribute('aria-expanded', String(!this.bar.hidden))
    button('pro').classList.toggle('active', !this.bar.hidden)
    if (file) {
      this.panel('vod', true)
      this.video.open(file)
    } else if (this.bar.hidden) {
      if (this.board.camera.orbit) this.view(false)
      this.panel()
    }
    this.update()
  }

  private panel(id?: 'score' | 'vod' | 'crosshair', force = false) {
    const score = el('score-panel'), vod = el('vod-panel')
    const aim = el('crosshair-panel')
    aim.hidden = id !== 'crosshair' || !aim.hidden
    button('crosshair').setAttribute('aria-expanded', String(!aim.hidden))
    button('crosshair').classList.toggle('active', !aim.hidden)
    score.hidden = id !== 'score' || !score.hidden
    vod.hidden = id !== 'vod' || !force && !vod.hidden
    if (!score.hidden) this.scores ??= new Scoreboard(this.board, this.focus)
    if (vod.hidden) this.video.suspend()
    if (id) this.closeInspector()
    this.split.scrollTop = 0
    this.split.hidden = score.hidden && vod.hidden && aim.hidden
    active(button('scoreboard'), !score.hidden)
    active(button('vod'), !vod.hidden)
    const workspace = el('workspace')
    workspace.scrollTop = this.split.hidden ? 0 : Math.max(0, el('stage').offsetHeight - workspace.clientHeight + 110)
    this.refresh()
  }

  closePanel() {
    if (!this.split.hidden) this.panel()
  }

  private update() {
    active(button('sight'), this.overlay.sight)
    active(button('sound-rings'), this.overlay.sound)
    this.board.invalidate()
    this.refresh()
  }

  watch(frame: Frame) {
    this.aim.watch(frame.t)
    if (this.bar.hidden) return
    const camera = this.board.camera
    if (camera.orbit) {
      const { yaw, tilt } = camera.orbit
      setText('orbit-hint', Math.round(yaw) + '° / ' + Math.round(tilt) + '°  ·  ' + label('orbit'))
    }
    if (!el('score-panel').hidden) this.scores?.watch(frame)
    if (!el('vod-panel').hidden) this.video.watch(frame)
    const height = button('elevation')
    if (height.getAttribute('aria-pressed') !== String(this.board.layers.height)) active(height, this.board.layers.height)
    const scope = select('sight-scope')
    const missing = this.overlay.scope === 'selected' && !this.board.follow
    scope.classList.toggle('missing', missing)
    const hint = label(missing ? 'selectHint' : 'scope')
    if (scope.title !== hint) scope.title = hint
  }

  dispose() {
    this.board.canvas.classList.remove('orbit')
    this.hint.remove()
    this.aim.dispose()
    this.video.dispose()
    this.bar.remove()
    this.split.remove()
    button('pro').removeAttribute('aria-controls')
    button('pro').classList.remove('active')
    button('pro').setAttribute('aria-expanded', 'false')
  }
}

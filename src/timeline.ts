import { palette, sideCue } from './paint.js'
import type { Board } from './board.js'
import { join } from './descriptions.js'
import { t } from './i18n.js'
import { side } from './model.js'
import { button, el, input, setDisabled, setText, escapeHTML as esc } from './ui.js'
import { clamp } from './geometry.js'
import type { MessageKey } from './i18n.js'
import type { ReplayEvent, Round } from './model.js'
import { lastSeekTime, liveStart, preciseTime, roundIndex, timeText, upperBound } from './time.js'
import type { Frame } from './playback.js'

const margin = 5
export function markerX(t: number, r: Round, width: number) {
  return margin + Math.max(1, width - 2 * margin) * clamp((t - r.start) / (r.end - r.start), 0, 1)
}

export function timelineTarget(x: number, width: number, round: Round, events: ReplayEvent[], snap = true, last = round.end) {
  const span = round.end - round.start
  const time = Math.min(last, Math.round(round.start + span * clamp((x - margin) / Math.max(1, width - 2 * margin), 0, 1)))
  if (snap && events.length) {
    const after = upperBound(events, time)
    const next = events[after]?.t <= last ? events[after] : undefined
    const prior = events[after - 1]?.t >= round.start ? events[after - 1] : undefined
    const nearby = !next || prior && time - prior.t <= next.t - time ? prior : next
    if (nearby && Math.abs(markerX(nearby.t, round, width) - x) <= 10) {
      // Stable input order breaks timestamp ties in both preview and click.
      const first = events[upperBound(events, nearby.t - 1)]
      return { time: first.t, event: first }
    }
  }
  return { time, event: undefined }
}

export function frameClock(frame: Frame): { text: string, hint: MessageKey, remaining?: string } {
  const { phase, spike, clock } = frame
  if (phase === 'POST-PLANT') {
    if (spike?.seconds === undefined) return { text: '+' + timeText(clock), hint: 'afterPlant' }
    const tenths = Math.ceil(Math.max(clock, 0) / 100)
    return { text: timeText(tenths * 100) + '.' + tenths % 10,
      hint: 'spikeCountdown', remaining: (tenths / 10).toFixed(1) }
  }
  if (phase === 'BUY' || phase === 'POST-ROUND') {
    return { text: timeText(Math.ceil(clock / 1000) * 1000),
      hint: phase === 'BUY' ? 'buyCountdown' : 'roundEndCountdown' }
  }
  return { text: '+' + timeText(clock), hint: phase === 'LIVE' ? 'liveElapsed' : 'roundElapsed' }
}

/** Snap fixed marks using the actual backing-store ratio, independent of
 * fractional CSS widths. Seeking and animated coordinates remain continuous. */
export function tickPixels(position: number, ratio: number, width = 1) {
  return [Math.round(position * ratio), Math.max(1, Math.round(width * ratio))] as const
}

export class Timeline {
  private timeline = el<HTMLCanvasElement>('timeline')
  private markers: ReplayEvent[][]
  private bands = document.createElement('canvas')
  private cached?: { round: Round, width: number, height: number }
  private index = -1

  constructor(private board: Board) {
    const { replay } = board
    this.markers = replay.events.map((events, i) => events.filter(e =>
      ['kill', 'plant', 'defuse', 'explode', 'ultimate'].includes(e.kind) || e === replay.firstHits[i]))
  }

  adjacent(time: number, direction: number) {
    const markers = this.markers[roundIndex(this.board.replay.data.rounds, time)]
    const i = direction < 0 ? upperBound(markers, Math.ceil(time) - 1) - 1 : upperBound(markers, time)
    return markers[i] as ReplayEvent | undefined
  }

  target(clientX: number, index: number, snap = true, rect = this.measure()) {
    const { rounds } = this.board.replay.data
    return timelineTarget(clientX - rect.left, rect.width, rounds[index], this.markers[index], snap, lastSeekTime(rounds, index))
  }

  localize() { this.index = -1; this.hide() }

  hide() {
    const tip = el('tip')
    tip.hidden = true
    tip.replaceChildren()
  }

  preview(clientX: number, index: number, snap = true) {
    const rect = this.measure()
    const target = this.target(clientX, index, snap, rect)
    const { event, time } = target
    const tip = el('tip')
    const { info } = this.board
    tip.hidden = false
    if (tip.dataset.time !== String(time) || !tip.childNodes.length || tip.dataset.snap !== String(!!event)) {
      tip.dataset.time = String(time)
      tip.dataset.snap = String(!!event)
      tip.innerHTML = event ? info.icon(event) + '<span>' + esc(info.detail(event)) + '</span>' :
        esc(preciseTime(time - this.board.replay.data.rounds[index].start))
    }
    const margin = tip.offsetWidth / 2 + 8
    tip.style.left = clamp(clientX - rect.left, margin - rect.left, innerWidth - rect.left - margin) + 'px'
    return target
  }

  measure() { return this.timeline.getBoundingClientRect() }

  private staticTrack(frame: Frame, w: number, h: number) {
    const c = this.cached, r = frame.round, { bands, timeline } = this
    if (c?.round === r && c.width === w && c.height === h &&
        bands.width === timeline.width && bands.height === timeline.height) return
    this.cached = { round: r, width: w, height: h }
    bands.width = timeline.width
    bands.height = timeline.height
    const ctx = bands.getContext('2d')!, rx = bands.width / w, ry = bands.height / h
    const mid = Math.round(h / 2), x = (t: number) => markerX(t, r, w)
    ctx.setTransform(rx, 0, 0, ry, 0, 0)
    const band = (t: number, tint: string) => {
      ctx.fillStyle = tint
      ctx.fillRect(x(t), mid - 4, w - 5 - x(t), 8)
    }
    band(r.start, '#35404e')
    if (r.live !== undefined) band(r.live, '#42647a')
    const plant = this.board.replay.plants[frame.index]
    if (plant) band(plant.t, '#8b672b')
    if (r.post !== undefined) band(r.post, '#343c4b')
    ctx.resetTransform()
    const [top, height] = tickPixels(mid + 7, ry, 3)
    ctx.fillStyle = '#8295a1'
    const step = Math.max(5000, Math.ceil((r.end - r.start) / 200000) * 1000)
    for (let t = r.start; t < r.end; t += step) {
      const [left, width] = tickPixels(x(t), rx)
      ctx.fillRect(left, top, width, height)
    }
  }

  update(frame: Frame, { width: w, height: h }: DOMRect) {
    const { round, index } = frame, { replay } = this.board
    if (this.index !== index) {
      this.index = index
      this.hide()
      input('seek').min = String(round.start)
      input('seek').max = String(lastSeekTime(replay.data.rounds, index))
      setText('total', timeText(round.end - round.start))
      const first = replay.firstAction(index), fallback = first?.kind === 'kill'
      const actions = [
        ['live', liveStart(round) !== undefined, 'jumpLiveHint', 'noLive'],
        ['first-hit', !!first, fallback ? 'firstKillHint' : 'firstHitHint', 'noHit'],
        ['plant', !!replay.plants[index], 'jumpPlantHint', 'noPlant'],
      ] as const
      for (const [key, available, hint, missing] of actions) setDisabled(key, !available, t(available ? hint : missing))
      const labels = button('first-hit').querySelectorAll('span')
      labels[0].textContent = t(fallback ? 'firstKill' : 'firstHit')
      labels[1].textContent = t(fallback ? 'firstKill' : 'hitShort')
    }
    setDisabled('lead-in', frame.t <= round.start)
    setText('elapsed', '+' + timeText(frame.t - round.start))
    input('seek').value = String(frame.t)
    input('seek').setAttribute('aria-valuetext', join(t('round', round.number), preciseTime(frame.t - round.start)))
    const canvas = this.timeline
    const dpr = Math.min(3, devicePixelRatio || 1)
    if (!w || !h) return
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr)
    }
    const ctx = canvas.getContext('2d')!
    this.staticTrack(frame, w, h)
    ctx.resetTransform()
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(this.bands, 0, 0)
    const rx = canvas.width / w, ry = canvas.height / h
    ctx.setTransform(rx, 0, 0, ry, 0, 0)
    const r = frame.round, mid = Math.round(h / 2)
    const x = (t: number) => markerX(t, r, w)
    ctx.fillStyle = '#83ebd75e'; ctx.fillRect(5, mid - 4, x(frame.t) - 5, 8)
    ctx.fillStyle = '#c9d9eb'
    for (const boundary of [r.live, r.post]) {
      if (boundary === undefined) continue
      const [left, width] = tickPixels(x(boundary), rx, 1.5)
      ctx.fillRect(left / rx, mid - 6, width / rx, 12)
    }
    for (const e of this.markers[index]) {
      const pos = x(e.t)
      ctx.save(); ctx.translate(pos, mid)
      const highlight = this.board.follow && (e.p === this.board.follow || e.target === this.board.follow || e.caster === this.board.follow)
      if (e.kind === 'kill') {
        const team = side(this.board.info.players.get(e.p ?? 0)?.team, r)
        ctx.fillStyle = palette[team]
        const size = highlight ? 4 : 2
        const [left, width] = tickPixels(pos - size / 2, rx, size)
        ctx.fillRect(left / rx - pos, -10, width / rx, 15)
        sideCue(ctx, team, [0, -10], highlight ? 4 : 3.5, 0.9)
      } else if (e.kind === 'damage') {
        ctx.rotate(Math.PI / 4)
        ctx.fillStyle = '#ffcc8e'
        ctx.fillRect(-3, -3, 6, 6)
      } else {
        const art = this.board.art
        const icon = e.kind === 'ultimate' ? art.skill(e, this.board.info.players.get(e.p ?? 0)?.agent)?.image : art.spike
        ctx.fillStyle = e.kind === 'defuse' ? palette.defend : e.kind === 'ultimate' ? '#c1aeff' : '#ffda78'
        ctx.fillRect(-1, -5, 2, 13)
        if (icon) ctx.drawImage(icon, -6, e.kind === 'ultimate' ? -18 : 6, 12, 12)
        else ctx.fillRect(-3, 7, 6, 6)
      }
      ctx.restore()
    }
    this.board.evidence?.timeline(ctx, frame, h, x, this.board.hideResults)
    ctx.fillStyle = '#e7fff9'; ctx.fillRect(x(frame.t) - 1, mid - 15, 2, 30)
    ctx.beginPath(); ctx.arc(x(frame.t), mid, 5, 0, 2 * Math.PI); ctx.fill()
  }
}

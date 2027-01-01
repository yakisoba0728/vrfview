import { clamp } from './geometry.js'
import { label } from './pro-strings.js'
import { preciseTime } from './time.js'
import type { Frame } from './playback.js'
import type { Transport } from './transport.js'
import { button, el, input, setText } from './ui.js'

export const offsetMs = (videoSeconds: number, replayMs: number) => Math.round(videoSeconds * 1000 - replayMs)
export const replayMs = (videoSeconds: number, offset: number) => Math.round(videoSeconds * 1000 - offset)
export function videoTarget(time: number, offset: number, duration: number) {
  const seconds = (time + offset) / 1000
  return { seconds: clamp(seconds, 0, duration), outside: seconds < 0 || seconds >= duration }
}

export class VideoSync {
  private video = el<HTMLVideoElement>('vod-video')
  private url?: string
  private offset?: number
  private requested?: number
  private failed = false
  private outside = false
  private playing = false

  constructor(private transport: Transport) {
    const video = this.video, picker = input('vod-file')
    button('vod-open').onclick = () => picker.click()
    picker.onchange = () => {
      if (picker.files?.length) this.open(picker.files[0])
      picker.value = ''
    }
    button('vod-clear').onclick = () => this.clear()
    video.onloadedmetadata = () => this.status()
    video.onerror = () => {
      if (this.url && video.error) {
        this.clear()
        this.failed = true
        this.status()
      }
    }
    button('vod-sync').onclick = () => {
      this.transport.play(false)
      video.pause()
      this.playing = false
      this.offset = this.offset === undefined ? offsetMs(video.currentTime, this.transport.frame().t) : undefined
      if (this.offset === undefined) video.playbackRate = 1
      this.requested = undefined
      this.outside = false
      this.status()
    }
    for (const node of document.querySelectorAll<HTMLButtonElement>('[data-nudge]')) {
      node.onclick = () => {
        if (this.offset === undefined) return
        this.offset += Number(node.dataset.nudge)
        this.watch(this.transport.frame(), true)
      }
    }
    // HTMLMediaElement queues events asynchronously. Ignore our own seeks by destination,
    // so a second user seek can still take precedence during decoding.
    video.onseeking = () => {
      if (el('vod-panel').hidden || this.offset === undefined ||
          this.requested !== undefined && Math.abs(video.currentTime - this.requested) < 0.02) return
      this.requested = undefined
      this.transport.jump(replayMs(video.currentTime, this.offset))
      if (!video.paused) this.transport.play(true)
    }
    video.onseeked = () => { if (!video.seeking) this.requested = undefined }
    video.onplay = () => {
      if (el('vod-panel').hidden) { video.pause(); return }
      if (this.offset === undefined || video.paused || this.transport.running) return
      this.transport.play(true)
      if (!this.transport.running) video.pause()
    }
    video.onpause = () => {
      if (!el('vod-panel').hidden && this.offset !== undefined && video.paused && this.playing) {
        this.playing = false
        if (this.transport.running) this.transport.play(false)
      }
    }
    window.addEventListener('pagehide', this.clear)
    this.status()
  }

  open(file: File) {
    this.clear()
    if (!/\.(mp4|webm)$/i.test(file.name)) {
      this.failed = true
      this.status()
      return
    }
    this.transport.play(false)
    this.url = URL.createObjectURL(file)
    this.video.src = this.url
    this.status()
  }

  clear = () => {
    this.offset = this.requested = undefined
    this.failed = this.outside = this.playing = false
    if (this.url) {
      this.video.pause()
      this.video.removeAttribute('src')
      this.video.load()
      URL.revokeObjectURL(this.url)
      this.url = undefined
    }
    this.status()
  }

  suspend() {
    this.playing = false
    this.video.pause()
    this.requested = undefined
  }

  dispose() {
    window.removeEventListener('pagehide', this.clear)
    this.clear()
  }

  status() {
    const locked = this.offset !== undefined
    this.video.hidden = !this.url
    button('vod-sync').disabled = !this.url || !this.video.readyState
    button('vod-clear').disabled = !this.url
    setText('vod-sync', label(locked ? 'unlock' : 'sync'))
    setText('vod-status', label(this.failed ? 'error' : !this.url ? 'local' : !locked ? 'calibrate' :
      this.outside ? 'outside' : 'locked'))
    for (const node of document.querySelectorAll<HTMLButtonElement>('[data-nudge]')) {
      const delta = Number(node.dataset.nudge) / 1000
      node.disabled = !locked
      node.textContent = (delta > 0 ? '+' : '') + delta.toFixed(1) + label('seconds')
      node.title = label('nudge') + ' ' + node.textContent
    }
    setText('vod-offset', locked ? (this.offset! >= 0 ? '+' : '') + (this.offset! / 1000).toFixed(3) + label('seconds') : '—')
  }

  watch(frame: Frame, force = false) {
    setText('vod-anchor', 'R' + frame.round.number + ' · ' + preciseTime(frame.t - frame.round.start))
    if (this.offset === undefined) return
    const { video, transport } = this
    const target = videoTarget(frame.t, this.offset, video.duration || Infinity)
    if (force || this.outside !== target.outside) {
      this.outside = target.outside
      this.status()
    }
    const run = transport.running && !target.outside
    // A native pause changes video.paused synchronously, then queues its event.
    // Only start on a replay transition so an intervening animation frame cannot undo it.
    const start = run && !this.playing
    this.playing = run
    if (video.playbackRate !== transport.rate) video.playbackRate = transport.rate
    if (!run && !video.paused) video.pause()
    const drift = Math.abs(video.currentTime - target.seconds)
    if (force || drift > (run ? 0.14 : 0.002) && (!video.seeking || !run || drift > 1)) {
      this.requested = target.seconds
      video.currentTime = target.seconds
    }
    if (start && video.paused) {
      const url = this.url
      void video.play().catch(() => {
        if (url !== this.url || !video.paused || !this.playing || !transport.running) return
        transport.play(false)
        setText('vod-status', label('blocked'))
      })
    }
  }
}

/** The only lazy entry point. Playback, imagery and player selection stay with the existing viewer. */
import type { Board } from '../board.js'
import { number, t } from '../i18n.js'
import type { MessageKey, Notice } from '../i18n.js'
import type { Point, Vec } from '../model.js'
import type { Frame } from '../playback.js'
import { active, button, el, setText } from '../ui.js'
import { Camera3D, canFollow, pick, screenRay } from './camera.js'
import type { Mode, View } from './camera.js'
import { uePoint, ueToGltf } from './coords3d.js'
import { Ground } from './ground.js'
import { CameraInput } from './input.js'
import { MapLoader } from './map-loader.js'
import type { LoadedMap, MapSource } from './map-loader.js'
import { Overlay } from './overlay.js'
import { Renderer } from './renderer.js'
import { TacticalScene } from './scene.js'

type Controls = {
  refresh: () => void
  message: (key: MessageKey) => void
  fail: (error: unknown) => void
}

const modes = ['orbit', 'free', 'pov'] as const
export class Viewer3D {
  private canvas = el<HTMLCanvasElement>('scene3d')
  private hud = el<HTMLCanvasElement>('overlay3d')
  private readonly abort = new AbortController()
  private readonly observer: ResizeObserver
  private readonly overlay: Overlay
  private readonly ground: Ground
  private readonly input: CameraInput
  private readonly scene = new TacticalScene()
  private readonly maps: MapLoader
  private renderer?: Renderer
  private camera: Camera3D
  private view?: View
  private frame?: Frame
  private cleared = false
  private labels = true
  private sights = true
  private cut = true
  private allowCut = false
  private levels?: Point
  private sites: { name: string, at: Vec }[] = []
  private notice?: Notice
  private background = ''

  constructor(private board: Board, private ui: Controls) {
    this.renderer = new Renderer(this.canvas)
    this.ground = new Ground(board)
    this.camera = new Camera3D(this.ground.bounds, ueToGltf, this.ground.originCm)
    this.overlay = new Overlay(this.hud, board)
    this.maps = new MapLoader(board.replay.data.map, map => this.install(map), notice => {
      this.notice = notice
      this.localize()
      ui.refresh()
    })
    const { signal } = this.abort
    this.input = new CameraInput(this.canvas, {
      camera: () => this.camera, refresh: ui.refresh, mode: mode => this.mode(mode), shoulder: () => this.shoulder(),
      pan: (dx, dy) => { if (this.board.follow) this.board.focus(); this.camera.pan(dx, dy) },
      click: (point, double) => this.click(point, double),
    }, signal)
    const action = (id: string, fn: () => void) => {
      button(id).addEventListener('click', () => {
        fn()
        this.sync()
        this.canvas.focus({ preventScroll: true })
        ui.refresh()
      }, { signal })
    }
    for (const mode of modes) action(mode + '3d', () => this.mode(mode))
    action('reset3d', () => this.focus())
    action('sights3d', () => { this.sights = !this.sights })
    action('labels3d', () => { this.labels = !this.labels })
    action('cut3d', () => { this.cut = !this.cut })
    action('shoulder3d', () => this.shoulder())
    action('clear3d', () => { this.cleared = true; this.maps.clear() })
    this.canvas.addEventListener('webglcontextlost', event => {
      event.preventDefault()
      this.input.clear()
      this.renderer = undefined
      this.localize()
    }, { signal })
    this.canvas.addEventListener('webglcontextrestored', () => {
      try {
        this.renderer = new Renderer(this.canvas)
        this.renderer.setMap(this.maps.current?.scene, this.levels)
        this.localize()
        ui.refresh()
      } catch (reason) { ui.fail(reason) }
    }, { signal })
    this.observer = new ResizeObserver(ui.refresh)
    this.observer.observe(this.canvas)
    if (board.follow) this.camera.focusOn(board.follow, 0, true)
    this.localize()
  }

  start(directory: string | null, source?: MapSource | null, files?: File[]) {
    this.cleared = source === null
    if (files) this.open(files)
    else if (source) void this.maps.restore(source)
    else if (directory !== null && !this.cleared && !this.board.replay.data.provenance.diagnostics.multipleMaps) {
      void this.maps.discover(directory || undefined)
    }
  }

  open(files: File[]) { void this.maps.open(files) }

  private install(map?: LoadedMap) {
    const matrix = map?.entry?.transformFromUeCm ?? ueToGltf
    const fit = map && this.ground.fit(map, matrix)
    this.renderer?.setMap(map?.scene, fit?.levels)
    this.levels = fit?.levels
    this.allowCut = !!fit?.enabled
    this.cut = true
    this.sites = (map?.entry?.referencePointsUeCm ?? []).flatMap(({ name, ueCm }) => {
      const label = /^Site ([ABC])$/i.exec(name ?? '')
      return label ? [{ name: label[1], at: uePoint(ueCm, matrix) }] : []
    })
    this.camera = new Camera3D(fit?.bounds ?? this.ground.bounds, matrix, this.ground.originCm)
    this.view = undefined
    this.input.clear()
    if (this.board.follow) this.camera.focusOn(this.board.follow, 0, true)
  }

  private sync() {
    const { mode, shoulder } = this.camera
    el('view3d').dataset.camera = mode
    for (const key of modes) active(button(key + '3d'), key === mode)
    active(button('shoulder3d'), shoulder)
    active(button('sights3d'), this.sights)
    active(button('labels3d'), this.labels)
    active(button('cut3d'), this.cut)
    button('cut3d').hidden = mode === 'pov' || !this.allowCut
    button('shoulder3d').hidden = mode !== 'pov'
    setText('hint3d', t(mode === 'free' ? 'freeHint' : mode === 'pov' ? 'povHint' : 'orbitHint'))
  }

  localize() {
    this.sync()
    const { current } = this.maps
    this.background = this.board.art.map ? t('minimap') : t('map3dGrid')
    const model = el('model3d')
    model.textContent = current?.file.name ?? this.background
    model.title = current ? t('map3dDetails', current.file.name, number(current.scene.triangles)) : this.background
    model.classList.toggle('loaded', !!current)
    button('clear3d').hidden = !current && !this.notice
    const status = el('status3d')
    status.hidden = !!this.renderer && !this.notice
    status.textContent = !this.renderer ? t('view3dLost') : this.notice ? t(this.notice.key, ...this.notice.values) : ''
    button('play').title = t(this.camera.mode === 'free' ? 'playFree3d' : 'playHint')
  }

  private mode(mode: Mode) {
    if (mode === 'pov') {
      this.camera.shoulder = false
      const players = this.frame?.players ?? []
      const player = this.board.follow ? players.find(p => p.id === this.board.follow) : players.find(canFollow)
      if (!player || !canFollow(player)) {
        this.ui.message('povUnavailable')
        mode = 'orbit'
      } else if (this.board.follow !== player.id) this.board.focus(player.id)
    }
    this.input.clear()
    this.camera.switch(mode, this.view)
    this.localize()
    this.ui.refresh()
  }

  private shoulder() {
    this.camera.shoulder = !this.camera.shoulder
    this.sync()
    this.ui.refresh()
  }

  focus(id?: number) {
    this.board.focus(id)
    if (id === undefined) { this.input.clear(); this.camera.reset() }
    else {
      if (this.camera.mode === 'free') this.input.clear()
      this.camera.focusOn(id, performance.now(), this.board.reduceMotion)
    }
    this.localize()
    this.ui.refresh()
  }

  private click(point: Point, double: boolean) {
    if (!this.view) return false
    const id = double && this.board.follow || this.overlay.pick(point) || pick(screenRay(this.view, point), this.scene.players)
    if (!id) return false
    this.focus(id)
    if (double) this.mode('pov')
    return true
  }

  get animating() { return !!this.renderer && (this.input.moving || this.camera.animating) }
  keydown(e: KeyboardEvent) { return this.input.keydown(e) }
  cancel() { this.input.clear() }

  draw(frame: Frame, now: number) {
    this.frame = frame
    if (!this.renderer) return
    const { width, height } = this.canvas.getBoundingClientRect()
    if (!width || !height) return
    const ratio = Math.min(3, devicePixelRatio || 1)
    for (const node of [this.canvas, this.hud]) {
      if (node.width !== Math.round(width * ratio)) node.width = Math.round(width * ratio)
      if (node.height !== Math.round(height * ratio)) node.height = Math.round(height * ratio)
    }
    this.camera.resize(width, height)
    this.input.update(now)
    const mode = this.camera.mode, selected = this.board.follow
    const follow = selected ? frame.players.find(p => p.id === selected) : undefined
    const view = this.view = this.camera.view(now, follow)
    if (mode !== this.camera.mode) {
      this.localize()
      this.ui.message('povUnavailable')
    }
    const pov = this.camera.mode === 'pov'
    const fallback = !this.maps.current
    if (fallback && this.background !== t(this.board.art.map ? 'minimap' : 'map3dGrid')) this.localize()
    const scene = this.scene.build(this.board.replay, frame, {
      matrix: this.camera.matrix, selected, pov: pov && !this.camera.shoulder ? selected : undefined,
      floor: fallback ? this.ground.floor : this.board.terrain.middleZ - this.ground.originCm,
      fallback, originCm: this.ground.originCm, sightlines: this.sights,
      reducedMotion: this.board.reduceMotion, spotlight: this.board.spotlight,
    })
    this.renderer.draw(view, scene, fallback ? this.ground.surface : undefined, !pov && this.cut)
    this.overlay.draw(view, scene, this.labels, pov, this.sites)
  }

  dispose() {
    this.abort.abort()
    this.observer.disconnect()
    this.maps.cancel()
    this.renderer?.dispose()
    this.canvas.width = this.canvas.height = this.hud.width = this.hud.height = 1
    button('play').title = t('playHint')
    const current = this.maps.current
    // Retain the file handle across 2D/3D switches, never the decoded geometry or GPU buffers.
    return current ? { file: current.file, entry: current.entry } : this.cleared ? null : undefined
  }
}

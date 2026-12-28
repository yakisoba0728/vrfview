/** The only lazy entry point. Playback, imagery and player selection stay with the existing viewer. */
import type { Board } from '../board.js'
import { findMapCalibration } from '../calibration/map-calibration.js'
import { language, number, t } from '../i18n.js'
import type { MessageKey, Notice } from '../i18n.js'
import type { Point } from '../model.js'
import type { Frame } from '../playback.js'
import { createFloorSampler } from '../tactical3d/index.js'
import type { DirectorState, FloorSampler } from '../tactical3d/index.js'
import type { SiteBeacon } from '../tactical3d/volumes.js'
import { active, button, el, select, setText } from '../ui.js'
import { Camera3D, canFollow, pick, screenRay } from './camera.js'
import type { Mode, View } from './camera.js'
import { ueToGltf } from './coords3d.js'
import { Ground } from './ground.js'
import { CameraInput } from './input.js'
import { MapLoader } from './map-loader.js'
import type { LoadedMap, MapSelection } from './map-loader.js'
import { Overlay } from './overlay.js'
import { Renderer } from './renderer.js'
import { TacticalScene } from './scene.js'
import type { Sidecars } from './sidecars.js'
import { siteReferences, sliceLevels, TacticalView } from './tactical.js'

type Controls = {
  refresh: () => void
  message: (key: MessageKey) => void
  fail: (error: unknown) => void
}

const modes = ['orbit', 'free', 'pov'] as const
const coverage = {
  overview: 'overview3d', duel: 'directorDuel', carrier: 'directorCarrier', spike: 'objective', 'post-plant': 'directorPlanted',
} as const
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
  private fitted?: Point
  private clipY?: number
  private floor?: number
  private sites: SiteBeacon[] = []
  private floorAt?: FloorSampler
  private tactical?: TacticalView
  private aspect = 0
  private volumes = true
  private broadcast = false
  private previous?: DirectorState
  private preset = ''
  private settings = false
  private truncated = false
  private notice?: Notice
  private background = ''

  constructor(private board: Board, private ui: Controls) {
    this.renderer = new Renderer(this.canvas)
    this.ground = new Ground(board)
    this.camera = new Camera3D(this.ground.bounds, ueToGltf, this.ground.originCm)
    this.overlay = new Overlay(this.hud, board)
    this.maps = new MapLoader(board.replay.data.map, (map, sidecars) => this.install(map, sidecars), notice => {
      this.notice = notice
      this.localize()
      ui.refresh()
    })
    const { signal } = this.abort
    this.input = new CameraInput(this.canvas, {
      camera: () => this.camera, refresh: ui.refresh, mode: mode => this.mode(mode), shoulder: () => this.shoulder(),
      director: () => this.director(), manual: () => this.manual(),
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
    action('director3d', () => this.director())
    action('settings3d', () => { this.settings = !this.settings })
    action('volumes3d', () => { this.volumes = !this.volumes })
    for (const id of ['preset3d', 'floor3d']) {
      const picker = select(id)
      picker.addEventListener('change', () => {
        if (id === 'preset3d') this.framePreset(picker.value)
        else {
          this.floor = picker.value === '' ? undefined : Number(picker.value)
          if (this.floor !== undefined) this.cut = true
        }
        this.sync()
        this.canvas.focus({ preventScroll: true })
        ui.refresh()
      }, { signal })
    }
    action('sights3d', () => { this.sights = !this.sights })
    action('labels3d', () => { this.labels = !this.labels })
    action('cut3d', () => {
      this.cut = !this.cut
      if (!this.cut) this.floor = undefined
    })
    action('shoulder3d', () => this.shoulder())
    action('clear3d', () => { this.cleared = true; this.maps.clear() })
    this.canvas.addEventListener('webglcontextlost', event => {
      event.preventDefault()
      this.input.clear()
      this.renderer?.dispose()
      this.renderer = undefined
      this.localize()
    }, { signal })
    this.canvas.addEventListener('webglcontextrestored', () => {
      try {
        this.renderer = new Renderer(this.canvas)
        this.renderer.setMap(this.maps.current?.scene, sliceLevels(this.fitted, this.clipY))
        this.localize()
        ui.refresh()
      } catch (reason) { ui.fail(reason) }
    }, { signal })
    this.observer = new ResizeObserver(ui.refresh)
    this.observer.observe(this.canvas)
    if (board.follow) this.camera.focusOn(board.follow, 0, true)
    this.localize()
  }

  start(directory: string | null, source?: MapSelection | null, files?: File[], calibration?: string | null) {
    this.cleared = source === null
    if (files) void this.maps.open(files, source ?? undefined)
    else if (source) void this.maps.restore(source)
    else if (!this.cleared && !this.board.replay.data.provenance.diagnostics.multipleMaps) {
      void this.maps.discover(directory === '' ? undefined : directory, calibration)
    }
  }

  open(files: File[]) { void this.maps.open(files) }

  private install(map: LoadedMap | undefined, sidecars: Sidecars) {
    const matrix = map?.entry?.transformFromUeCm ?? ueToGltf
    const standard = matrix.every((v, i) => v === ueToGltf[i])
    if (map !== this.maps.current) {
      const fit = map && this.ground.fit(map, matrix)
      const floorAt = map && standard ? createFloorSampler(map.scene) : undefined
      this.renderer?.setMap(map?.scene, fit?.levels)
      this.fitted = fit?.levels
      this.floorAt = floorAt
      this.allowCut = !!fit?.enabled
      this.cut = true
      this.clipY = this.floor = undefined
      this.sites = standard ? [] : siteReferences(map?.entry)
      this.camera = new Camera3D(fit?.bounds ?? this.ground.bounds, matrix, this.ground.originCm)
      this.view = undefined
      this.input.clear()
      if (this.board.follow) this.camera.focusOn(this.board.follow, 0, true)
    } else if (sidecars.calibration !== this.maps.sidecars.calibration) this.floor = undefined
    this.previous = undefined
    this.tactical = undefined
    this.aspect = 0
    if (!standard) this.manual()
  }

  /** A resize refits the shots, never the expensive GLB surface index. */
  private resize(width: number, height: number) {
    this.camera.resize(width, height)
    const aspect = width / height
    if (this.aspect === aspect) return
    this.aspect = aspect
    if (!this.camera.matrix.every((v, i) => v === ueToGltf[i])) return
    const { originCm } = this.ground
    const floorCm = this.maps.current ? this.board.terrain.middleZ - originCm : this.ground.floor
    this.tactical = new TacticalView(this.board.replay, {
      ...this.maps.sidecars, aspect, floorAt: this.floorAt, floorCm, originCm,
    }, this.maps.current?.entry)
    this.previous = undefined
    if (this.preset) {
      const pose = this.tactical.presets.find(p => p.id === this.preset)
      if (pose) this.camera.frameShot(pose)
      else this.preset = ''
    }
    this.choices()
    this.sync()
  }

  private choices() {
    const defaults = new Option(t('presets3d'), '')
    defaults.disabled = true
    const presets = this.tactical?.presets ?? []
    select('preset3d').replaceChildren(defaults, ...presets.map(({ id }) =>
      new Option(id === 'overview' ? t('overview3d') : t('site', id), id)))
    const floors = this.tactical?.floors ?? []
    select('floor3d').replaceChildren(new Option(t('floors3d'), ''),
      ...floors.map(i => new Option(t('floor3d', i + 1), String(i))))
  }

  private sync() {
    const { mode, shoulder } = this.camera
    el('view3d').dataset.camera = this.broadcast ? 'director' : mode
    for (const key of modes) active(button(key + '3d'), !this.broadcast && key === mode)
    active(button('director3d'), this.broadcast)
    active(button('shoulder3d'), shoulder)
    active(button('sights3d'), this.sights)
    active(button('labels3d'), this.labels)
    active(button('volumes3d'), this.volumes)
    active(button('cut3d'), this.cut)
    button('cut3d').hidden = mode === 'pov' || !this.allowCut
    button('shoulder3d').hidden = mode !== 'pov'
    button('director3d').hidden = !this.tactical
    el('preset-choice3d').hidden = !this.tactical
    el('floor-choice3d').hidden = !this.maps.current || !this.tactical?.floors.length || mode === 'pov'
    select('floor3d').value = this.floor?.toString() ?? ''
    select('preset3d').value = this.preset
    el('floor-choice3d').classList.toggle('active', this.floor !== undefined)
    el('preset-choice3d').classList.toggle('active', !!this.preset)
    setText('floor-short3d', this.floor === undefined ? '' : String(this.floor + 1))
    setText('preset-short3d', this.preset === 'overview' ? '◎' : this.preset)
    el('toolbar3d').classList.toggle('settings', this.settings)
    button('settings3d').setAttribute('aria-expanded', String(this.settings))
    this.hint()
  }

  private hint() {
    const focus = this.previous?.focus
    const { mode } = this.camera
    const hint = mode === 'free' ? 'freeHint' : mode === 'pov' ? 'povHint' : 'orbitHint'
    const message = this.broadcast ? t('directorHint', t(coverage[focus ?? 'overview'])) : t(hint)
    setText('hint3d', message)
    button('director3d').title = this.broadcast ? message : t('directorTitle')
  }

  localize() {
    this.choices()
    this.sync()
    const { current } = this.maps
    this.background = this.board.art.map ? t('minimap') : t('map3dGrid')
    const model = el('model3d')
    model.textContent = current?.file.name ?? this.background
    const { calibration, specs } = this.maps.sidecars
    const description = current ? t('map3dDetails', current.file.name, number(current.scene.triangles)) : this.background
    const calibrated = findMapCalibration(calibration, this.board.replay.data.map)
    model.title = [description, calibrated && t('map3dCalibrated'), specs && t('map3dSpecs')].filter(Boolean).join(' · ')
    model.classList.toggle('loaded', !!current)
    button('clear3d').hidden = !current && !this.notice && !calibration && !specs
    const status = el('status3d')
    status.hidden = !!this.renderer && !this.notice && !this.truncated
    status.textContent = !this.renderer ? t('view3dLost') : this.notice ? t(this.notice.key, ...this.notice.values) :
      this.truncated ? t('view3dLimited') : ''
    button('play').title = t(this.camera.mode === 'free' ? 'playFree3d' : 'playHint')
  }

  private manual() {
    if (!this.broadcast && !this.preset) return
    this.broadcast = false
    this.previous = undefined
    this.preset = ''
    this.sync()
  }

  private director() {
    if (!this.tactical) return
    this.input.clear()
    this.broadcast = !this.broadcast
    this.previous = undefined
    this.preset = ''
    this.board.focus()
    this.camera.switch('orbit')
    this.camera.shoulder = false
    this.localize()
    this.ui.refresh()
  }

  private framePreset(id: string) {
    const pose = this.tactical?.presets.find(p => p.id === id)
    if (!pose) return
    this.manual()
    this.input.clear()
    this.board.focus()
    this.preset = id
    this.camera.frameShot(pose, this.board.reduceMotion ? undefined : performance.now())
    this.localize()
  }

  private mode(mode: Mode) {
    this.manual()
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
    this.manual()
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
  seek() { this.cancel(); this.previous = undefined }

  draw(frame: Frame, now: number) {
    this.frame = frame
    if (!this.renderer) return
    const rect = this.canvas.getBoundingClientRect()
    const { width, height } = rect
    if (!width || !height) return
    const ratio = Math.min(3, devicePixelRatio || 1)
    for (const node of [this.canvas, this.hud]) {
      if (node.width !== Math.round(width * ratio)) node.width = Math.round(width * ratio)
      if (node.height !== Math.round(height * ratio)) node.height = Math.round(height * ratio)
    }
    this.resize(width, height)
    this.input.update(now)
    const mode = this.camera.mode, selected = this.board.follow
    const follow = selected ? frame.players.find(p => p.id === selected) : undefined
    const manual = this.broadcast ? undefined : this.camera.view(now, follow)
    if (mode !== this.camera.mode) {
      this.localize()
      this.ui.message('povUnavailable')
    }
    const pov = this.camera.mode === 'pov'
    const fallback = !this.maps.current
    if (fallback && this.background !== t(this.board.art.map ? 'minimap' : 'map3dGrid')) this.localize()
    const firstPerson = pov && !this.camera.shoulder ? selected : undefined
    const tactical = this.tactical?.layer.buildTacticalFrame(frame, {
      view: manual ?? (shot => { this.camera.frameShot(shot); return this.camera.view(now) }),
      previous: this.board.reduceMotion ? undefined : this.previous, selected, pov: firstPerson,
      layer: this.floor, sites: this.volumes, barriers: this.volumes, sightlines: this.sights,
      labels: this.labels, lang: language, compact: width < 520 || height < 310,
      reserved: this.labels ? this.overlay.reserved(rect, pov) : undefined,
      siteReferences: this.volumes ? this.tactical.references : undefined, reducedMotion: this.board.reduceMotion,
    })
    if (this.broadcast && tactical) {
      const changed = this.previous?.focus !== tactical.director.focus
      this.previous = tactical.director
      if (changed) this.hint()
    }
    if (this.clipY !== tactical?.clipY) {
      this.clipY = tactical?.clipY
      this.renderer.setMap(this.maps.current?.scene, sliceLevels(this.fitted, this.clipY))
    }
    if (this.truncated !== !!tactical?.truncated) {
      this.truncated = !!tactical?.truncated
      this.localize()
    }
    const view = this.view = tactical?.view ?? manual!
    const scene = this.scene.build(this.board.replay, frame, {
      matrix: this.camera.matrix, selected, pov: firstPerson, tactical,
      floor: fallback ? this.ground.floor : this.board.terrain.middleZ - this.ground.originCm,
      fallback, originCm: this.ground.originCm, sightlines: this.sights,
      reducedMotion: this.board.reduceMotion, spotlight: this.board.spotlight,
    })
    this.renderer.draw(view, scene, fallback ? this.ground.surface : undefined, !pov && this.cut)
    this.overlay.draw(view, scene, this.labels, pov, this.volumes ? this.sites : [])
  }

  dispose() {
    this.abort.abort()
    this.observer.disconnect()
    this.maps.cancel()
    this.renderer?.dispose()
    this.canvas.width = this.canvas.height = this.hud.width = this.hud.height = 1
    button('play').title = t('playHint')
    return this.maps.selection ?? (this.cleared ? null : undefined)
  }
}

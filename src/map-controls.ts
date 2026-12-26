import { decodeImage, release } from './assets.js'
import { restoreMap, saveMap } from './local-map.js'
import type { LocalMap } from './local-map.js'
import type { Board } from './board.js'
import { download } from './download.js'
import { boundTransform, calibration, determinant, neutral, orientImage, twoPoint } from './geometry.js'
import { active, button, el, input, select } from './ui.js'
import { t, ViewerError } from './i18n.js'
import type { MessageKey } from './i18n.js'
import type { Point } from './model.js'

type Callbacks = {
  refresh: () => void
  message: (key: MessageKey) => void
  begin: () => void
  done: () => void
}

export class MapControls {
  private layer?: LocalMap
  private anchors: Point[] = []
  private clicks: Point[] = []
  private active?: HTMLImageElement
  private priorImage = true
  private priorMarkers = true
  private generation = 0
  private key: string
  private disposed = false

  constructor(private board: Board, private callbacks: Callbacks) {
    const level = board.replay.data.map
    this.key = level.url || level.name
    select('anchors').replaceChildren()
    this.localize()
    select('rotation').value = '0°'
    select('rotation').onchange = () => {
      board.camera.orientation.rotation = parseInt(select('rotation').value, 10)
      this.refresh()
    }
    for (const axis of ['x', 'y'] as const) {
      const k = axis === 'x' ? 'flipX' : 'flipY'
      active(button('flip-' + axis), false)
      button('flip-' + axis).onclick = () => {
        const o = board.camera.orientation
        o[k] = !o[k]
        active(button('flip-' + axis), o[k])
        this.refresh()
      }
      button('image-' + axis).onclick = () => {
        if (!this.layer) return
        const o = this.layer.orientation
        o[k] = !o[k]
        this.sync(true)
      }
    }
    button('image-rotate').onclick = () => {
      if (!this.layer) return
      const o = this.layer.orientation
      o.rotation = (o.rotation + 90) % 360
      this.sync(true)
    }
    input('opacity').oninput = () => {
      if (!this.layer) return
      this.layer.opacity = Number(input('opacity').value) / 100
      this.sync()
    }
    input('opacity').onchange = () => this.sync(true)
    button('map-remove').onclick = () => {
      this.cancel()
      this.generation++
      release(this.layer?.image)
      this.layer = undefined
      this.sync(true)
    }
    button('cal-save').onclick = () => {
      if (!this.board.custom) return
      const data = JSON.stringify({ affine: this.board.custom.transform }, null, 2)
      download(new Blob([data], { type: 'application/json' }), 'map-calibration.json')
    }
    button('start-cal').onclick = () => this.begin(this.layer?.image)
    button('align-game').onclick = () => this.begin(board.art.adjustable?.image)
    button('reset-game').onclick = () => {
      if (!board.art.align()) this.callbacks.message('alignmentStorage')
      this.artworkChanged()
      this.refresh()
    }
    button('cancel-cal').onclick = () => this.cancel()
    el('cal-image').onclick = (e) => this.clickImage(e)
    this.sync()
    if (this.key !== 'Unknown map') {
      void restoreMap(this.key).then(layer => {
        if (this.generation || this.disposed) { release(layer?.image); return }
        this.layer = layer
        this.sync()
      }).catch(() => {})
    }
  }

  localize() {
    const anchors = select('anchors')
    const value = anchors.value
    anchors.replaceChildren(new Option(t('manual'), 'manual'))
    const points = this.board.terrain.markers
    const label = (i: number) => points[i].kind === 'site' ? points[i].label :
      t(points[i].kind === 'attack' ? 'attackSpawn' : 'defendSpawn')
    for (let i = 0; i < points.length; i++) {
      for (let j = i + 1; j < points.length; j++) {
        anchors.add(new Option(label(i) + ' → ' + label(j), i + ',' + j))
      }
    }
    if (Array.from(anchors.options).some(o => o.value === value)) anchors.value = value
    if (this.active) this.instructions()
  }

  dispose() {
    this.disposed = true
    this.cancel(false)
    release(this.layer?.image)
  }
  private refresh() { this.board.invalidate(); this.callbacks.refresh() }

  artworkChanged() {
    const { adjustable, map } = this.board.art
    // Switching languages or sources can replace the image being aligned.
    if (this.active && this.active !== (this.layer?.image ?? adjustable?.image)) this.cancel()
    el('game-alignment').hidden = !!this.layer || !adjustable
    el('reset-game').hidden = !map
  }

  private sync(persist = false) {
    const layer = this.layer
    el('local-tools').hidden = !layer
    this.artworkChanged()
    if (layer) {
      const { image, opacity, orientation } = layer
      this.board.custom = { image, opacity, transform: orientImage(layer.transform, orientation, image.naturalWidth, image.naturalHeight) }
      input('opacity').value = String(Math.round(layer.opacity * 100))
      button('image-rotate').querySelector('span')!.textContent = orientation.rotation + '°'
      active(button('image-x'), orientation.flipX)
      active(button('image-y'), orientation.flipY)
    } else this.board.custom = undefined
    if (persist) {
      if (this.key !== 'Unknown map') {
        const generation = this.generation
        void saveMap(this.key, layer).catch(() => {
          if (!this.disposed && this.generation === generation) this.callbacks.message('storageError')
        })
      } else this.callbacks.message('mapUnknown')
    }
    this.refresh()
  }

  async open(file: File) {
    if (!/\.(png|webp|svg)$/i.test(file.name)) throw new ViewerError('imageError')
    this.cancel()
    const generation = ++this.generation
    let image
    try { image = await decodeImage(file) }
    catch (reason) {
      if (generation === this.generation && !this.disposed) throw reason
      return
    }
    if (generation !== this.generation || this.disposed) { release(image); return }
    release(this.layer?.image)
    this.layer = { image, blob: file, opacity: 0.82, orientation: neutral(),
      transform: boundTransform(this.board.camera.bounds) }
    this.board.layers.image = true
    this.sync(true)
    this.callbacks.message('imageLoaded')
  }

  async import(file: File) {
    if (!this.layer) throw new ViewerError('noImage')
    const layer = this.layer, generation = ++this.generation
    let transform
    try { transform = calibration(JSON.parse(await file.text())) }
    catch {
      if (!this.disposed && this.generation === generation) throw new ViewerError('alignmentError')
      return
    }
    if (this.disposed || generation !== this.generation || layer !== this.layer) return
    this.cancel()
    layer.transform = transform
    layer.orientation = neutral()
    this.sync(true)
    this.callbacks.message('aligned')
  }

  get calibrating() { return !!this.active }
  private begin(image?: HTMLImageElement) {
    if (this.active || !image) return
    this.generation++
    this.active = image
    this.callbacks.begin()
    this.board.follow = undefined
    this.board.camera.reset()
    this.priorImage = this.board.layers.image
    this.priorMarkers = this.board.layers.markers
    this.board.layers.image = false
    this.board.layers.markers = true
    this.anchors = []; this.clicks = []
    const choice = this.layer ? select('anchors').value : 'manual'
    if (choice !== 'manual') this.anchors = choice.split(',').map(i => this.board.terrain.markers[Number(i)].point)
    el('calibration').hidden = false
    this.instructions()
    this.refresh()
  }

  cancel(reopen = true) {
    if (!this.active) return
    this.active = undefined
    this.board.layers.image = this.priorImage
    this.board.layers.markers = this.priorMarkers
    el('calibration').hidden = true
    const canvas = el<HTMLCanvasElement>('cal-image')
    canvas.hidden = true
    canvas.width = canvas.height = 0
    if (reopen) { this.callbacks.done(); this.refresh() }
  }

  private instructions() {
    const onImage = this.anchors.length === 2
    el('cal-image').hidden = !onImage
    const choice = select('anchors')
    const names = !this.layer || choice.value === 'manual' ? [] : choice.selectedOptions[0].text.split(' → ')
    const caption = onImage ? t('imagePoint', names[this.clicks.length] ?? t('point', this.clicks.length + 1)) :
      t('boardPoint', this.anchors.length + 1)
    el('cal-caption').textContent = caption
    if (onImage) this.resize()
  }

  worldPoint(screen: Point) {
    if (!this.active || this.anchors.length >= 2) return
    this.anchors.push(this.board.camera.world(screen))
    this.instructions()
    this.refresh()
  }

  private fit() {
    const canvas = el<HTMLCanvasElement>('cal-image'), image = this.active!
    const w = canvas.clientWidth, h = canvas.clientHeight
    const s = Math.max(0.0001, Math.min((w - 20) / image.naturalWidth, (h - 70) / image.naturalHeight))
    const width = image.naturalWidth * s, height = image.naturalHeight * s
    return { w, h, s, x: (w - width) / 2, y: (h - height) / 2 + 23, width, height }
  }

  resize() {
    if (!this.active || this.anchors.length < 2) return
    const canvas = el<HTMLCanvasElement>('cal-image')
    const { x, y, w, h, width, height, s } = this.fit()
    if (!w || !h) return
    const ratio = Math.min(devicePixelRatio || 1, 3)
    canvas.width = Math.round(w * ratio)
    canvas.height = Math.round(h * ratio)
    const ctx = canvas.getContext('2d')!
    ctx.scale(canvas.width / w, canvas.height / h)
    ctx.fillStyle = '#0b1118'; ctx.fillRect(0, 0, w, h)
    ctx.drawImage(this.active, x, y, width, height)
    ctx.strokeStyle = '#46576a'
    ctx.strokeRect(x, y, width, height)
    for (const [u, v] of this.clicks) this.pin(ctx, x + u * s, y + v * s)
  }

  private pin(ctx: CanvasRenderingContext2D, x: number, y: number) {
    ctx.save()
    ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2)
    ctx.fillStyle = '#161d24'; ctx.fill()
    ctx.strokeStyle = '#ffce65'; ctx.lineWidth = 2; ctx.stroke()
    ctx.restore()
  }

  annotate() {
    if (!this.active || this.anchors.length !== 1) return
    const ctx = this.board.canvas.getContext('2d')!
    const [a, b, c, d, e, f] = this.board.camera.matrix, [x, y] = this.anchors[0]
    this.pin(ctx, a * x + c * y + e, b * x + d * y + f)
  }

  private clickImage(e: MouseEvent) {
    if (!this.active) return
    const { x, y, s, width, height } = this.fit()
    if (e.offsetX < x || e.offsetX > x + width || e.offsetY < y || e.offsetY > y + height) return
    this.clicks.push([(e.offsetX - x) / s, (e.offsetY - y) / s])
    if (this.clicks.length < 2) { this.instructions(); return }
    try {
      const mirrored = !!this.board.custom && determinant(this.board.custom.transform) < 0
      const transform = twoPoint(this.anchors[0], this.anchors[1], this.clicks[0], this.clicks[1],
        this.active.naturalWidth, this.active.naturalHeight, mirrored)
      this.priorImage = true
      if (this.layer) {
        this.layer.transform = transform
        this.layer.orientation = neutral()
        this.sync(true)
        this.callbacks.message('alignedSaved')
      } else {
        this.callbacks.message(this.board.art.align(transform) ? 'alignedSaved' : 'alignmentStorage')
        this.artworkChanged()
        this.board.invalidate()
      }
    } catch { this.callbacks.message('pointError') }
    this.cancel()
  }
}

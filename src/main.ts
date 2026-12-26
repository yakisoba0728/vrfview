import { Art } from './assets.js'
import { Board, defaultLayers } from './board.js'
import type { Layer } from './board.js'
import { demo, DEMO_ROUND, DEMO_TIME } from './demo.js'
import { downloadDemo } from './download.js'
import { guide, initializeControls, translateControls } from './controls.js'
import type { Tool } from './drawing.js'
import { clamp, distance } from './geometry.js'
import { svg } from './glyphs.js'
import { Hud } from './hud.js'
import { active, button, el, input, select } from './ui.js'
import { errorNotice, initialLanguage, language, number, setLanguage, t as tr, ViewerError } from './i18n.js'
import type { InlineValue, MessageKey, Notice } from './i18n.js'
import { bundleUrl } from './importers.js'
import { MapControls } from './map-controls.js'
import type { Bundle, Point } from './model.js'
import { Replay } from './playback.js'
import type { Heat } from './playback.js'

const query = new URL(location.href).searchParams
const canvas = el<HTMLCanvasElement>('board')
const inspector = el('inspector'), dialog = el<HTMLDialogElement>('shortcuts')
let board!: Board, hud: Hud, maps: MapControls
let t = 0, running = false, speed = 1, loop = false, last = 0
let animation = 0, toastTimeout = 0, worker: Worker | undefined
let pointer: { id: number, start: Point, previous: Point, moved: boolean } | undefined
const assetKey = 'vrfview:runtime-imagery'
let assetsEnabled = query.get('assets') !== 'off'
try { if (!query.has('assets')) assetsEnabled = localStorage.getItem(assetKey) !== 'off' } catch { /* Optional browser store. */ }

setLanguage(initialLanguage(query))
initializeControls()
let notice: Notice | undefined
let demoMap: 'Foundry' | 'Bind' = query.get('demo') === 'foundry' ? 'Foundry' : 'Bind'

function message(key?: MessageKey, hold = false, ...values: InlineValue[]) {
  const toast = el('toast')
  clearTimeout(toastTimeout)
  notice = key ? { key, values } : undefined
  el('workspace').setAttribute('aria-busy', String(hold))
  toast.hidden = !key
  toast.textContent = key ? tr(key, ...values) : ''
  if (key && !hold) toastTimeout = window.setTimeout(() => { toast.hidden = true; notice = undefined }, 3800)
}

function error(reason: unknown) {
  const { key, values } = errorNotice(reason)
  message(key, false, ...values)
}

function refresh() {
  if (!animation) animation = requestAnimationFrame(render)
}
function render(now: number) {
  animation = 0
  const { replay } = board
  if (running && last) {
    t = replay.advance(t, Math.max(0, now - last) * speed, loop)
    if (t >= replay.data.rounds.at(-1)!.end) play(false)
  }
  last = running ? now : 0
  const frame = replay.frame(t)
  board.draw(frame)
  maps.annotate()
  hud.update(frame)
  canvas.classList.toggle('zoomed', board.camera.zoom > 1)
  button('undo').disabled = button('clear').disabled = !board.sketch.count(frame.index)
  if (running) refresh()
}
const frame = () => board.replay.frame(t)
function seek(value: number) {
  const rounds = board.replay.data.rounds
  t = clamp(value, rounds[0].start, rounds.at(-1)!.end)
  last = 0
  refresh()
}
function jumpRound(index: number) {
  const list = board.replay.data.rounds
  const next = list[clamp(index, 0, list.length - 1)]
  seek(next.start)
}
function play(value: boolean) {
  if (value && maps?.calibrating) return
  if (value && t >= board.replay.data.rounds.at(-1)!.end) jumpRound(0)
  running = value
  last = 0
  const toggle = button('play')
  toggle.innerHTML = svg(value ? 'pause' : 'play')
  toggle.setAttribute('aria-label', tr(value ? 'pause' : 'play'))
  refresh()
}
function step(direction: number) { play(false); seek(board.replay.step(t, direction)) }
function setSpeed(n: number) {
  speed = n
  select('speeds').value = String(n)
}
function setTool(tool: Tool) {
  board.sketch.cancel()
  board.sketch.tool = tool
  if (tool !== 'pan') { board.layers.drawings = true; syncLayers() }
  canvas.classList.toggle('draw', tool !== 'pan')
  for (const node of document.querySelectorAll<HTMLElement>('[data-tool]')) active(node, node.dataset.tool === tool)
  refresh()
}
function showStage() {
  // On small displays the roster sits below the map in the same scroll area.
  el('workspace').scrollTop = 0
}
function follow(id?: number) {
  board.follow = board.follow === id ? undefined : id
  if (board.follow) {
    board.camera.zoom = Math.max(board.camera.zoom, 1.55)
    showStage()
  } else board.camera.reset()
  refresh()
}
function reset() {
  board.follow = undefined
  board.camera.reset()
  refresh()
}
function centerZoom(ratio: number) {
  const { camera } = board
  camera.zoomAt([camera.width / 2, camera.height / 2], ratio)
  refresh()
}
function syncLayers() {
  for (const box of document.querySelectorAll<HTMLInputElement>('[data-layer]')) {
    box.checked = board.layers[box.dataset.layer as Layer]
  }
  active(button('heat'), board.layers.heat)
  select('trail').value = String(board.trail)
  select('heat-who').value = String(board.heat.who)
  select('measure').value = board.heat.mode
  input('heat-all').checked = board.heat.all
  board.invalidate()
  refresh()
}
function toggleHeat() { board.layers.heat = !board.layers.heat; syncLayers() }

const panels = { events: 'events', layers: 'display', map: 'more', heat: 'heatSettings' } as const
type Panel = keyof typeof panels
let currentPanel: Panel | undefined

function panel(which?: Panel) {
  currentPanel = which
  inspector.hidden = !which
  inspector.classList.toggle('popover', which === 'heat')
  el('panel-title').textContent = which ? tr(panels[which]) : ''
  for (const node of document.querySelectorAll<HTMLElement>('.panel')) node.hidden = node.id !== which + '-panel'
  for (const node of document.querySelectorAll<HTMLElement>('[data-panel]')) {
    const selected = !!which && node.dataset.panel === which
    node.classList.toggle('active', selected)
    node.setAttribute('aria-expanded', String(selected))
  }
  refresh()
}
function drawing(show: boolean) {
  if (show && maps.calibrating) return
  if (show) { panel(); showStage() }
  el('tools').hidden = !show
  button('draw').setAttribute('aria-expanded', String(show))
  button('draw').classList.toggle('active', show)
  setTool(show ? 'pen' : 'pan')
}
function help() {
  guide(board.art)
  dialog.showModal()
}
function switchLanguage() {
  setLanguage(language === 'ko' ? 'en' : 'ko', true)
  if (query.has('lang')) {
    query.set('lang', language)
    history.replaceState(null, '', '?' + query + location.hash)
  }
  translateControls()
  hud.localize()
  maps.localize()
  button('play').setAttribute('aria-label', tr(running ? 'pause' : 'play'))
  if (notice) el('toast').textContent = tr(notice.key, ...notice.values)
  el('tip').hidden = true
  canvas.title = ''
  if (currentPanel) panel(currentPanel)
  loadAssets(document.body.classList.contains('pending'))
}
function loadAssets(defer = false) {
  board.art.dispose()
  const art = board.art = new Art()
  input('assets').checked = assetsEnabled
  const changed = () => {
    if (board.art !== art) return
    el('asset-state').textContent = tr(art.status)
    el('asset-state').dataset.state = art.status
    maps.artworkChanged()
    if (dialog.open || (art.status !== 'loading' && el('legend').childElementCount)) guide(art)
    hud.invalidate()
    board.invalidate()
    refresh()
  }
  if (assetsEnabled && !defer) void art.load(board.replay.data, changed)
  changed()
}

function install(data: Bundle, synthetic = false, deferImagery = false) {
  const next = new Board(canvas, new Replay(data))
  maps?.dispose()
  board?.art.dispose()
  board = next
  t = synthetic ? data.rounds[DEMO_ROUND].start + DEMO_TIME : data.rounds[0].live ?? data.rounds[0].start
  hud = new Hud(board)
  maps = new MapControls(board, {
    refresh, message,
    begin: () => { panel(); play(false); drawing(false); canvas.classList.add('draw') },
    done: () => { canvas.classList.remove('draw'); panel('map'); syncLayers() },
  })
  pointer = undefined
  showStage()
  play(false)
  setSpeed(1)
  loop = false
  active(button('loop'), loop)
  panel()
  button('save-demo').hidden = !synthetic
  syncLayers()
  drawing(false)
  loadAssets(deferImagery)
  const initialURL = document.body.classList.contains('pending')
  if (!deferImagery) document.body.classList.remove('pending')
  if (!synthetic) {
    const partial = ['valplay', 'jsonl'].includes(data.provenance.source)
    if (partial) message('partialLoaded')
    else if (initialURL) message()
    else message('loaded', false, data.players.length, data.rounds.length)
  }
}

function showAfterLoadError() {
  if (document.body.classList.contains('pending')) {
    document.body.classList.remove('pending')
    loadAssets()
  }
}

function readReplay(files: File[]) {
  worker?.terminate()
  play(false)
  message('reading', true)
  const reader = worker = new Worker(new URL('./import-worker.js', import.meta.url), { type: 'module' })
  reader.onmessage = ({ data }: MessageEvent<{ progress?: number, error?: Notice, bundle?: Bundle }>) => {
    if (reader !== worker) return
    if (data.progress) { message('readingRows', true, number(data.progress)); return }
    reader.terminate()
    worker = undefined
    if (data.bundle) install(data.bundle)
    else {
      showAfterLoadError()
      message(data.error?.key ?? 'error', false, ...data.error?.values ?? [])
    }
  }
  reader.onerror = () => {
    if (reader !== worker) return
    reader.terminate()
    worker = undefined
    showAfterLoadError()
    message('workerError')
  }
  reader.postMessage(files)
}

function openFiles(files: File[]) {
  if (!files.length) return
  if (files.length === 1 && /\.(svg|png|webp)$/i.test(files[0].name)) {
    void maps.open(files[0]).then(syncLayers).catch(error)
  } else readReplay(files)
}

function showDemo(map: typeof demoMap) {
  worker?.terminate()
  worker = undefined
  message()
  demoMap = map
  install(demo(demoMap), true)
}
button('demo').onclick = () => showDemo('Bind')
button('foundry').onclick = () => showDemo('Foundry')
button('language').onclick = switchLanguage
button('save-demo').onclick = async () => {
  const save = button('save-demo')
  save.disabled = true
  try { await downloadDemo(demoMap) } catch (reason) { error(reason) }
  finally { save.disabled = false }
}
button('open').onclick = () => input('file').click()
button('map-open').onclick = () => input('image-file').click()
button('cal-open').onclick = () => input('cal-file').click()
for (const id of ['file', 'image-file', 'cal-file']) {
  input(id).onchange = () => {
    const files = Array.from(input(id).files ?? [])
    if (id === 'cal-file' && files[0]) void maps.import(files[0]).catch(error)
    else openFiles(files)
    input(id).value = ''
  }
}
let drag = 0
window.addEventListener('dragenter', e => {
  if (!e.dataTransfer?.types.includes('Files')) return
  e.preventDefault()
  drag++
  el('drop').hidden = false
})
window.addEventListener('dragover', e => e.preventDefault())
window.addEventListener('dragleave', () => { drag = Math.max(0, drag - 1); if (!drag) el('drop').hidden = true })
window.addEventListener('drop', e => {
  e.preventDefault()
  drag = 0
  el('drop').hidden = true
  openFiles(Array.from(e.dataTransfer?.files ?? []))
})

button('play').onclick = () => play(!running)
button('back').onclick = () => seek(t - 5000)
button('forward').onclick = () => seek(t + 5000)
select('speeds').onchange = () => { setSpeed(Number(select('speeds').value)); select('speeds').blur() }
button('previous').onclick = () => jumpRound(frame().index - 1)
button('next').onclick = () => jumpRound(frame().index + 1)
button('loop').onclick = () => { loop = !loop; active(button('loop'), loop) }
input('seek').oninput = () => {
  const slider = input('seek')
  const final = board.replay.data.rounds.at(-1)!.end
  seek(Math.min(Number(slider.value), Number(slider.max) === final ? final : Number(slider.max) - 1))
}
input('seek').onpointermove = e => hud.tooltip(e.clientX, frame())
input('seek').onpointerleave = () => { el('tip').hidden = true }
button('zoom-in').onclick = () => centerZoom(1.25)
button('zoom-out').onclick = () => centerZoom(0.8)
button('reset').onclick = reset
button('following').onclick = reset
button('undo').onclick = () => { board.sketch.undo(frame().index); refresh() }
button('clear').onclick = () => { board.sketch.clear(frame().index); refresh() }
button('help').onclick = help
button('draw').onclick = () => drawing(el('tools').hidden)
button('all-kills').onclick = () => { panel('events'); hud.filter('kill', frame().index) }
button('dismiss').onclick = () => dialog.close()
button('close').onclick = () => panel()
button('heat').onclick = toggleHeat
input('assets').onchange = () => {
  assetsEnabled = input('assets').checked
  try { localStorage.setItem(assetKey, assetsEnabled ? 'on' : 'off') } catch { /* session-only */ }
  loadAssets()
}
button('defaults').onclick = () => {
  board.layers = defaultLayers()
  board.trail = 0
  board.heat = { mode: 'positions', who: 'all', all: false }
  syncLayers()
}
select('trail').onchange = () => { board.trail = Number(select('trail').value); refresh() }
for (const id of ['measure', 'heat-who', 'heat-all']) {
  el(id).onchange = () => {
    const who = select('heat-who').value
    board.heat = { mode: select('measure').value as Heat['mode'], who: Number(who) || who as Heat['who'], all: input('heat-all').checked }
    board.layers.heat = true
    syncLayers()
  }
}
for (const box of document.querySelectorAll<HTMLInputElement>('[data-layer]')) {
  box.onchange = () => { board.layers[box.dataset.layer as Layer] = box.checked; syncLayers() }
}
select('event-round').onchange = () => {
  const filter = document.querySelector<HTMLElement>('[data-filter].active')?.dataset.filter
  hud.filter(filter ?? 'all', Number(select('event-round').value))
  refresh()
}

document.addEventListener('click', event => {
  const node = event.target instanceof Element && event.target.closest('button')
  if (!node) return
  const d = node.dataset
  if (d.panel) panel(node.classList.contains('active') ? undefined : d.panel as Panel)
  if (d.round) jumpRound(Number(d.round))
  if (d.time) {
    play(false)
    seek(Number(d.time))
    showStage()
    if (matchMedia('(max-width: 930px)').matches) panel()
  }
  if (d.player) follow(Number(d.player))
  if (d.tool) setTool(d.tool as Tool)
  if (d.filter) { hud.filter(d.filter, Number(select('event-round').value)); refresh() }
})

function local(e: MouseEvent): Point {
  const rect = canvas.getBoundingClientRect()
  return [e.clientX - rect.left, e.clientY - rect.top]
}
function coordinates(q: Point) {
  const [x, y] = board.camera.world(q)
  canvas.title = board.sketch.tool === 'pan' ? board.tooltip(q) : ''
  el('coordinates').textContent = `X ${Math.round(x)}   Y ${Math.round(y)} cm`
}
canvas.addEventListener('wheel', e => {
  e.preventDefault()
  const q = local(e)
  board.follow = undefined
  board.camera.zoomAt(q, Math.exp(-clamp(e.deltaY * (e.deltaMode ? 16 : 1), -300, 300) * 0.0016))
  coordinates(q)
  refresh()
}, { passive: false })
canvas.ondblclick = () => { if (!maps.calibrating && board.sketch.tool === 'pan') reset() }
canvas.onpointerdown = e => {
  if (e.button !== 0 || pointer) return
  const q = local(e)
  if (maps.calibrating) { maps.worldPoint(q); return }
  canvas.setPointerCapture(e.pointerId)
  pointer = { id: e.pointerId, start: q, previous: q, moved: false }
  if (board.sketch.tool !== 'pan') {
    play(false)
    board.sketch.begin(frame().index, board.camera.world(q))
  }
}
canvas.onpointermove = e => {
  const q = local(e)
  coordinates(q)
  if (!pointer || pointer.id !== e.pointerId) return
  pointer.moved ||= distance(q, pointer.start) > 3
  if (board.sketch.tool !== 'pan') board.sketch.move(board.camera.world(q))
  else if (pointer.moved) {
    board.follow = undefined
    board.camera.pan(q[0] - pointer.previous[0], q[1] - pointer.previous[1])
  }
  pointer.previous = q
  refresh()
}
canvas.onpointerup = e => {
  if (!pointer || pointer.id !== e.pointerId) return
  if (board.sketch.tool !== 'pan') board.sketch.finish()
  else if (!pointer.moved) {
    const id = board.pick(local(e))
    if (id) follow(id)
  }
  pointer = undefined
  refresh()
}
canvas.onpointercancel = () => { pointer = undefined; board.sketch.cancel(); refresh() }
canvas.onpointerleave = () => { el('coordinates').textContent = '' }

window.onkeydown = e => {
  if (dialog.open) return
  if (e.key === 'Escape') {
    if (maps.calibrating) maps.cancel()
    else if (!inspector.hidden) panel()
    else if (!el('tools').hidden) drawing(false)
    else reset()
    return
  }
  if (e.key === '?') { help(); return }
  if (maps.calibrating || e.altKey) return
  if (e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) return
  if (e.target instanceof HTMLInputElement && !['range', 'checkbox'].includes(e.target.type)) return
  if (e.metaKey || e.ctrlKey) {
    if (e.key.toLowerCase() === 'z') { e.preventDefault(); button('undo').click() }
    return
  }
  if (e.key === ' ') { e.preventDefault(); if (!e.repeat) play(!running); return }
  const key = e.key.toLowerCase()
  if (key === 'arrowleft' || key === 'arrowright') {
    if (e.target instanceof HTMLInputElement) return
    jumpRound(frame().index + (key === 'arrowleft' ? -1 : 1))
  } else if (key === 'j' || key === 'l') seek(t + (key === 'j' ? -5000 : 5000))
  else if (key === '[' || key === ']') step(key === '[' ? -1 : 1)
  else if (key === 'r') reset()
  else if (key === 'h') toggleHeat()
  else if (/^\d$/.test(key)) {
    const id = hud.hotkeys[(Number(key) + 9) % 10]
    if (id) follow(id)
  } else return
  e.preventDefault()
}

// A URL-selected match should not trigger any requests for the demo's portraits.
document.body.classList.toggle('pending', !!query.get('bundle'))
install(demo(demoMap), true, !!query.get('bundle'))
window.addEventListener('online', () => {
  if (assetsEnabled && ['fallback', 'partial'].includes(board.art.status)) loadAssets()
})
new ResizeObserver(() => { board.resize(); maps.resize(); refresh() }).observe(el('stage'))
window.addEventListener('resize', () => {
  board.resize()
  maps.resize()
  hud.revealRound()
  refresh()
})
if (query.get('bundle')) {
  try {
    const address = bundleUrl(query.get('bundle')!, location.href)
    message('opening', true)
    const initial = board
    void fetch(address, { redirect: 'error' }).then(async response => {
      if (!response.ok) throw new ViewerError('serverError', response.status)
      const blob = await response.blob()
      if (board === initial && !worker) readReplay([new File([blob], 'replay.vrfview.json')])
    }).catch(reason => {
      if (board === initial && !worker) { showAfterLoadError(); error(reason) }
    })
  } catch (reason) { showAfterLoadError(); error(reason) }
}

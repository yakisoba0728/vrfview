import { Art } from './assets.js'
import { Board, defaultLayers, layerNames } from './board.js'
import type { Layer } from './board.js'
import { demo, DEMO_ROUND, DEMO_TIME } from './demo.js'
import { downloadDemo } from './download.js'
import { tools } from './drawing.js'
import type { Tool } from './drawing.js'
import { clamp, distance } from './geometry.js'
import { svg } from './glyphs.js'
import type { Icon } from './glyphs.js'
import { active, button, el, explanation, Hud, input, select } from './hud.js'
import { bundleUrl } from './importers.js'
import { MapControls } from './map-controls.js'
import type { Bundle, Point } from './model.js'
import { Replay, speeds } from './playback.js'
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

for (const item of document.querySelectorAll<HTMLElement>('[data-icon]')) {
  item.innerHTML = svg(item.dataset.icon as Icon)
}
el('speeds').innerHTML = speeds.map(n => `<button data-speed="${n}" aria-label="Speed ${n}x">${n}×</button>`).join('')
el('tools').innerHTML = Object.entries(tools).map(([key, title]) =>
  `<button data-tool="${key}" title="${title}" aria-label="${title}">${svg(key as Icon)}</button>`).join('') +
  `<hr><button id="undo" title="Undo drawing" aria-label="Undo drawing">${svg('undo')}</button>
  <button id="clear" title="Clear this round" aria-label="Clear drawings for round">${svg('clear')}</button>`
el('layer-options').innerHTML = (Object.keys(layerNames) as Layer[]).filter(k => k !== 'heat').map(key =>
  `<label class="line" title="${Object.hasOwn(explanation, key) ? explanation[key as keyof typeof explanation] : ''}">${layerNames[key]}<input type="checkbox" data-layer="${key}"></label>`).join('')

function message(text: string, hold = false) {
  const toast = el('toast')
  clearTimeout(toastTimeout)
  toast.hidden = !text
  toast.textContent = text
  if (!hold) toastTimeout = window.setTimeout(() => { toast.hidden = true }, 3800)
}

function error(reason: unknown) {
  message(reason instanceof Error && !(reason instanceof SyntaxError) ? reason.message : 'Could not read this file.')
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
  toggle.setAttribute('aria-label', value ? 'Pause' : 'Play')
  refresh()
}
function step(direction: number) { play(false); seek(board.replay.step(t, direction)) }
function setSpeed(n: number) {
  speed = n
  for (const node of document.querySelectorAll<HTMLElement>('[data-speed]')) active(node, Number(node.dataset.speed) === n)
}
function setTool(tool: Tool) {
  board.sketch.cancel()
  board.sketch.tool = tool
  if (tool !== 'pan') { board.layers.drawings = true; syncLayers() }
  canvas.classList.toggle('draw', tool !== 'pan')
  for (const node of document.querySelectorAll<HTMLElement>('[data-tool]')) active(node, node.dataset.tool === tool)
  refresh()
}
function follow(id?: number) {
  board.follow = board.follow === id ? undefined : id
  if (board.follow) board.camera.zoom = Math.max(board.camera.zoom, 1.55)
  else board.camera.reset()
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

function panel(which?: string) {
  inspector.hidden = !which
  for (const node of document.querySelectorAll<HTMLElement>('.panel')) node.hidden = node.id !== which + '-panel'
  for (const node of document.querySelectorAll<HTMLElement>('[data-tab],[data-panel]')) {
    const selected = !!which && (node.dataset.tab ?? node.dataset.panel) === which
    if (node.classList.contains('match-name')) continue
    active(node, selected)
  }
  refresh()
}
function loadAssets(defer = false) {
  board.art.dispose()
  const art = board.art = new Art()
  input('assets').checked = assetsEnabled
  const changed = () => {
    if (board.art !== art) return
    el('asset-state').textContent = (assetsEnabled ? 'ON · ' : 'OFF · ') + art.status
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
    begin: () => { panel(); play(false); setTool('pan'); canvas.classList.add('draw') },
    done: () => { canvas.classList.remove('draw'); panel('map'); syncLayers() },
  })
  pointer = undefined
  play(false)
  setSpeed(1)
  loop = false
  active(button('loop'), loop)
  panel()
  button('save-demo').hidden = !synthetic
  syncLayers()
  setTool('pan')
  loadAssets(deferImagery)
  document.title = data.map.name + ' · vrfview'
  if (!synthetic) {
    const partial = ['valplay', 'jsonl'].includes(data.provenance.source)
    message(partial ? 'Partial projection loaded. Open Data for missing layers.' :
      `Replay loaded · ${data.players.length} players · ${data.rounds.length} rounds`)
  }
}

function readReplay(files: File[]) {
  worker?.terminate()
  play(false)
  message('Reading replay on this device…', true)
  const reader = worker = new Worker(new URL('./import-worker.js', import.meta.url), { type: 'module' })
  reader.onmessage = ({ data }: MessageEvent<{ progress?: string, error?: string, bundle?: Bundle }>) => {
    if (reader !== worker) return
    if (data.progress) { message(data.progress, true); return }
    reader.terminate()
    worker = undefined
    if (data.bundle) install(data.bundle)
    else message(data.error ?? 'Cannot load replay')
  }
  reader.onerror = () => { reader.terminate(); worker = undefined; message('Replay reader failed. Check file type and available memory.') }
  reader.postMessage(files)
}

function openFiles(files: File[]) {
  if (!files.length) return
  if (files.length === 1 && /\.(svg|png|webp)$/i.test(files[0].name)) {
    void maps.open(files[0]).then(syncLayers).catch(error)
  } else readReplay(files)
}

button('demo').onclick = () => { worker?.terminate(); worker = undefined; message(''); install(demo(), true) }
button('save-demo').onclick = async () => {
  const save = button('save-demo')
  save.disabled = true
  try { await downloadDemo() } catch (reason) { error(reason) }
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
button('step-back').onclick = () => step(-1)
button('step-forward').onclick = () => step(1)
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
button('help').onclick = () => dialog.showModal()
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
  board.trail = 3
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
  if (d.panel) panel(node.classList.contains('active') ? undefined : d.panel)
  if (d.tab) panel(d.tab)
  if (d.round) jumpRound(Number(d.round))
  if (d.time) { play(false); seek(Number(d.time)) }
  if (d.player) follow(Number(d.player))
  if (d.speed) setSpeed(Number(d.speed))
  if (d.tool) setTool(d.tool as Tool)
  if (d.filter) { hud.filter(d.filter, Number(select('event-round').value)); refresh() }
})

function local(e: MouseEvent): Point {
  const rect = canvas.getBoundingClientRect()
  return [e.clientX - rect.left, e.clientY - rect.top]
}
function coordinates(q: Point) {
  const [x, y] = board.camera.world(q)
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
    else if (board.sketch.tool !== 'pan') setTool('pan')
    else reset()
    return
  }
  if (e.key === '?') { dialog.showModal(); return }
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
install(demo(), true, !!query.get('bundle'))
window.addEventListener('online', () => {
  if (assetsEnabled && ['fallback', 'partial'].includes(board.art.status)) loadAssets()
})
new ResizeObserver(() => { board.resize(); maps.resize(); refresh() }).observe(el('stage'))
window.addEventListener('resize', () => { board.resize(); maps.resize(); refresh() })
if (query.get('bundle')) {
  try {
    const address = bundleUrl(query.get('bundle')!, location.href)
    message('Opening local bundle…', true)
    const initial = board
    void fetch(address, { redirect: 'error' }).then(async response => {
      if (!response.ok) throw new Error('Replay unavailable on this server (' + response.status + ')')
      const blob = await response.blob()
      if (board === initial && !worker) readReplay([new File([blob], 'replay.vrfview.json')])
    }).catch(error)
  } catch (reason) { error(reason) }
}

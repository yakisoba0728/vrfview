/** Exercise the production viewer with a synthetic, silent local recording. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { demo, DEMO_ROUND } from '../dist/demo.js'
import { guard, site } from './browser-drop-tools.mjs'
import { controls } from './browser-tools.mjs'

async function recording() {
  const canvas = document.createElement('canvas')
  canvas.width = 96
  canvas.height = 64
  const ctx = canvas.getContext('2d')
  const stream = canvas.captureStream(10)
  const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' })
  const chunks = []
  recorder.ondataavailable = e => chunks.push(e.data)
  const done = new Promise(resolve => { recorder.onstop = resolve })
  recorder.start()
  for (let i = 0; i < 22; i++) {
    ctx.fillStyle = i % 2 ? '#329780' : '#113143'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  recorder.stop()
  await done
  stream.getTracks().forEach(track => track.stop())
  const dataTransfer = new DataTransfer()
  dataTransfer.items.add(new File(chunks, 'synthetic.webm', { type: 'video/webm' }))
  window.recorded = dataTransfer.files[0]
  window.clip = dataTransfer
  document.dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true, cancelable: true }))
}

const work = mkdtempSync(join(tmpdir(), 'pro-viewer-'))
const host = await site()
let client
try {
  client = await guard(join(work, 'profile'), host)
  const { send, evaluate: js, settled } = client
  const { resize, check, pointerClick, seek, select, tick, rect } = controls(client)
  await resize(1366, 820)
  await send('Page.navigate', { url: host.base + '/?assets=off&lang=en' })
  await check('document.getElementById("round-number")?.textContent==="R11"')
  await settled()
  assert.ok(!host.requests.some(name => name.startsWith('pro-') || name === 'pro.js'))
  await js(`window.get = id => document.getElementById(id)
    window.releases = 0
    const release = URL.revokeObjectURL.bind(URL)
    URL.revokeObjectURL = url => { releases++; release(url) }
    window.pixels = () => get("board").toDataURL()`)
  await pointerClick('#pro')
  await check('get("pro-style")?.sheet && !get("pro-bar").hidden')
  await tick()
  await js('window.before = pixels()')
  await pointerClick('#sight')
  assert.ok(await js('get("sight").ariaPressed==="true" && before !== pixels()'))
  await select('#sight-scope', 'selected')
  await pointerClick('#sound-rings')
  await pointerClick('#elevation')
  assert.ok(await js('get("sound-rings").ariaPressed==="true" && get("elevation").ariaPressed==="true"'))
  await pointerClick('#scoreboard')
  await check('get("score-rows").children.length === 10')
  await seek(0)
  const scores = () => js('Array.from(get("score-rows").children, row => row.children[1].textContent)')
  const before = await scores()
  await seek(0.99)
  assert.notDeepEqual(await scores(), before)
  await seek(0)
  assert.deepEqual(await scores(), before)
  await pointerClick('#score-rows button')
  await check('!get("following").hidden && get("score-rows").firstChild.ariaPressed==="true"')
  await pointerClick('#language')
  assert.ok(await js('get("sight").textContent==="시야각" && get("scoreboard").textContent==="스코어보드" && get("sound-rings").textContent==="사운드 링"'))
  await pointerClick('#vod')
  assert.ok(await js('get("vod").textContent==="VOD 동기화" && get("vod-sync").disabled'))
  assert.ok((await rect('#board')).right <= (await rect('#pro-split')).left + 1)
  await pointerClick('#language')
  await js('(' + recording + ')()')
  await check('!get("vod-sync").disabled')
  await js('window.v = get("vod-video"); window.startTime = +get("seek").value')
  await pointerClick('#vod-sync')
  assert.equal(await js('get("vod-status").textContent'), 'Locked')
  await pointerClick('[data-nudge="100"]')
  await check('!v.seeking && Math.abs(v.currentTime - 0.1) < 0.03')
  await js('get("seek").value = startTime + 400; get("seek").dispatchEvent(new Event("input"))')
  await check('!v.seeking && Math.abs(v.currentTime - 0.5) < 0.03')
  await js('v.currentTime = 0.9')
  await check('Math.abs(+get("seek").value - startTime - 800) < 10')
  await pointerClick('#scoreboard')
  await pointerClick('#vod')
  assert.ok(await js('releases === 0 && get("vod-status").textContent === "Locked"'))
  await select('#speeds', '0.5')
  await pointerClick('#play')
  await check('!v.paused && v.playbackRate === 0.5')
  await js('v.pause()')
  await check('get("play").ariaLabel==="Play"')
  await js('v.currentTime = 0.2')
  await check('!v.seeking && Math.abs(+get("seek").value - startTime - 100) < 10')
  await js('v.play()')
  await check('get("play").ariaLabel==="Pause"')
  await pointerClick('#play')
  await check('v.paused')
  await pointerClick('#next-kill')
  await check('get("vod-status").textContent==="Outside video range"')
  // Re-anchor just before a kill so jumping to it lands inside the clip.
  const sample = demo('Bind'), round = sample.rounds[DEMO_ROUND]
  const kill = sample.events.find(e => e.kind === 'kill' && e.t >= round.start && e.t < round.end)
  await pointerClick('#vod-sync')
  await js(`get("seek").value = ${kill.t - 300}; get("seek").dispatchEvent(new Event("input")); v.currentTime = 0.25`)
  await check('!v.seeking && Math.abs(v.currentTime - 0.25) < 0.03')
  await pointerClick('#vod-sync')
  await pointerClick('#next-kill')
  await check('!v.seeking && Math.abs(v.currentTime - 0.55) < 0.03')
  await pointerClick('#vod-clear')
  assert.ok(await js('!v.hasAttribute("src") && releases===1 && get("vod-sync").disabled'))
  await js('get("vod-file").files = clip.files; get("vod-file").dispatchEvent(new Event("change"))')
  await check('!get("vod-sync").disabled')
  await resize(390, 800)
  assert.ok((await rect('#board')).bottom <= (await rect('#pro-split')).top + 1)
  await pointerClick('#scoreboard')
  assert.ok(await js('get("pro-split").scrollWidth <= get("pro-split").clientWidth + 1'))
  await resize(320, 480)
  assert.ok(await js('get("strip").clientWidth >= 44 && document.documentElement.scrollWidth <= innerWidth'))
  await resize(1280, 720)
  await pointerClick('#demo')
  await check('!get("pro-bar") && releases===2')
  await js(`{
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(recorded)
    document.dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true, cancelable: true }))
  }`)
  await check('get("vod-sync") && !get("vod-sync").disabled')
  await js('window.dispatchEvent(new PageTransitionEvent("pagehide"))')
  assert.ok(await js('!get("vod-video").hasAttribute("src") && releases===3'))
  await settled()
  assert.deepEqual(host.faults, [])
  console.log('Pro viewer passed in EN and KO with local video, no external requests and no console errors')
} finally {
  await client?.close()
  host.server.close()
  rmSync(work, { recursive: true, force: true })
}

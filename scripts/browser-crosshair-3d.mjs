/** Production Chromium with a local synthetic replay, clipboard stub and request guard. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { synthetic } from '../tests/fixtures/review.mjs'
import { guard, site } from './browser-drop-tools.mjs'
import { controls } from './browser-tools.mjs'

const work = mkdtempSync(join(tmpdir(), 'viewer-3d-'))
const host = await site()
let client
try {
  client = await guard(join(work, 'profile'), host)
  const { send, evaluate: js, settled } = client
  const { resize, check, pointerClick, mouse, key, file, tick, rect } = controls(client)
  const code = '0;P;c;5;h;0;0l;4;0o;2;0a;1;0f;0;1b;0'
  const seek = async t => {
    await js(`get('seek').value = ${t}; get('seek').dispatchEvent(new Event('input'))`)
    await tick()
  }
  await resize(1366, 820)
  await send('Page.navigate', { url: host.base + '/?assets=off&lang=en' })
  await check('document.getElementById("round-number")?.textContent==="R11"')
  await settled()
  assert.ok(!host.requests.some(name => /crosshair|isometric/.test(name)))
  await js(`window.get = id => document.getElementById(id)
    window.pixels = () => get('board').toDataURL()
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async v => { window.copied = v } } })`)
  await pointerClick('#pro')
  await check('get("pro-style")?.sheet && get("view-3d")?.ariaPressed === "false"')
  await tick()
  await js('window.flat = pixels()')
  await pointerClick('#view-3d')
  assert.ok(await js('get("view-3d").ariaPressed === "true" && flat !== pixels()'))
  await js('window.start = pixels(); window.angle = get("orbit-hint").textContent')
  const box = await rect('#board')
  const x = box.x + box.width / 2, y = box.y + box.height / 2
  await mouse('mousePressed', x, y)
  await mouse('mouseMoved', x + 95, y + 65)
  await mouse('mouseReleased', x + 95, y + 65)
  await tick()
  assert.ok(await js('angle !== get("orbit-hint").textContent && start !== pixels()'))
  await js('window.turned = pixels()')
  await pointerClick('#zoom-in')
  assert.ok(await js('turned !== pixels()'))
  await pointerClick('#reset')
  await check('angle === get("orbit-hint").textContent && start === pixels()')
  await pointerClick('#view-3d')
  assert.ok(await js('flat === pixels()'))

  await pointerClick('#crosshair')
  await pointerClick('#crosshair-code')
  await send('Input.insertText', { text: code })
  await check('get("crosshair-preview").querySelectorAll("rect").length === 4')
  await pointerClick('[data-size="4"]')
  assert.equal((await rect('#crosshair-preview svg')).width, 256)
  await pointerClick('[data-size="1"]')
  assert.equal((await rect('#crosshair-preview svg')).width, 64)
  await pointerClick('#crosshair-copy')
  assert.equal(await js('copied'), code)
  await js('get("crosshair-code").select()')
  await send('Input.insertText', { text: '0;P;c;8;u;<script>' })
  assert.ok(await js('get("crosshair-copy").disabled && !get("crosshair-preview").firstChild'))
  await pointerClick('#language')
  assert.ok(await js('get("crosshair").textContent==="조준선 미리보기" && get("view-3d").textContent==="3D 뷰" && get("crosshair-copy").textContent==="공유 코드 복사"'))
  await pointerClick('#crosshair-code')
  await key('Escape')
  assert.ok(await js('get("crosshair-panel").hidden && document.activeElement===get("crosshair")'))
  await pointerClick('#language')

  const data = synthetic()
  data.players[0].share_code = code
  data.players[1].crosshair = { primary: { color: 'FF0000FF', display_center_dot: true, center_dot_size: 3 } }
  data.review.crosshairs = [{ p: 1, t: 2000, share_code: '0;P;c;4' }]
  data.tracks[0].samples[3] = 350
  data.events.splice(3, 0, { t: 320, kind: 'shot', p: 2, at: [200, 20, 10], vector: [.5, .5, .2] },
    { t: 330, end: 700, kind: 'ability', projectile: true, p: 1, at: [100, 20, 350],
      motion: [440, 110, 60, 450, 690, 325, 85, 10] })
  const path = join(work, 'synthetic.json')
  writeFileSync(path, JSON.stringify(data))
  await file('#file', [path])
  await check('get("map-name").textContent==="Grid" && get("pro-bar")?.hidden')
  await settled()
  await seek(400)
  await js('window.copied = undefined')
  await pointerClick('[data-player="1"]')
  await check('!get("player-crosshair").hidden')
  await pointerClick('#player-crosshair')
  assert.equal(await js('copied'), code)
  await pointerClick('#pro')
  await pointerClick('#view-3d')
  await pointerClick('#scoreboard')
  await check('get("score-rows").querySelectorAll("svg").length === 2')
  await seek(2600)
  await pointerClick('#player-crosshair')
  assert.equal(await js('copied'), '0;P;c;4')
  await seek(400)
  await pointerClick('#score-rows button:nth-child(2)')
  await pointerClick('#crosshair')
  await check('get("crosshair-preview").querySelector("rect")?.getAttribute("width")==="3"')
  await js('navigator.clipboard.writeText = async () => { throw Error() }')
  await pointerClick('#crosshair-copy')
  assert.ok(await js('get("crosshair-code").selectionEnd === get("crosshair-code").value.length && get("crosshair-status").textContent.includes("Ctrl")'))
  await resize(390, 800, 2)
  assert.ok(await js('get("pro-split").scrollWidth <= get("pro-split").clientWidth + 1'))
  await pointerClick('#crosshair')
  await pointerClick('#view-3d')
  await resize(1280, 720)
  await pointerClick('#demo')
  await check('!get("player-crosshair") && !get("orbit-hint") && !get("board").classList.contains("orbit")')
  await settled()
  assert.deepEqual(host.faults, [])
  console.log('Crosshair and 3D viewer passed in EN and KO with no console errors or external requests')
} finally {
  await client?.close()
  host.server.close()
  rmSync(work, { recursive: true, force: true })
}

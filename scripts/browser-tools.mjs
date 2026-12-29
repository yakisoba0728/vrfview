import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { until } from './chrome.mjs'

const decoderFiles = new Set(['wasm/vrfkit_wasm.js', 'wasm/vrfkit_wasm_bg.wasm',
  'licenses/vrfkit/LICENSE','licenses/vrfkit/NOTICE.md','licenses/vrfkit/vendor/oozextract/LICENSE',
  'licenses/vrfkit/THIRD-PARTY-NOTICES.md'])

export async function viewerServer(packed, sparse, { root = 'dist', serve } = {}) {
  const server = createServer((req, res) => {
    const path = req.url.split('?')[0].replace(/^\/vrfview\//, '/')
    if (sparse && path === '/sparse.vrfview.json') {
      res.setHeader('Content-Type', 'application/json')
      res.end(JSON.stringify(sparse))
    } else if (packed && path === '/sample.vrfview.json.gz') {
      res.setHeader('Content-Type', 'application/gzip')
      res.end(packed)
    } else {
      const file = path === '/' ? 'index.html' : path.slice(1)
      if (!decoderFiles.has(file) &&
        !/^(?:(?:(?:coaching|review|wasm-drop)\/)?[a-z0-9-]+\.(?:html|js|css)|LICENSE|NOTICE\.md)$/.test(file)) {
        res.writeHead(404); res.end(); return
      }
      const mime = { html: 'text/html', css: 'text/css', js: 'text/javascript', wasm: 'application/wasm' }[file.split('.').at(-1)] ?? 'text/plain; charset=utf-8'
      res.setHeader('Content-Type', mime)
      if (serve?.(file, req, res)) return
      if (!existsSync(join(root, file))) { res.writeHead(404); res.end(); return }
      res.end(readFileSync(join(root, file)))
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  return { server, base }
}

export function controls({ send, evaluate: js }) {
  const check = (expr, timeout) => until(() => js(expr), expr, timeout)
  const tick = () => js('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true))))')
  const node = selector => `document.querySelector(${JSON.stringify(selector)})`
  const click = async selector => { await js(node(selector) + '.click()'); await tick() }
  const select = async (selector, value) => {
    await js(`{const s=${node(selector)};s.value=${JSON.stringify(value)};s.dispatchEvent(new Event("change"))}`)
    await tick()
  }
  const resize = async (width, height, deviceScaleFactor = 1) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor, mobile: false })
    await tick()
  }
  const codes = { ' ': 32, Tab: 9, Escape: 27, Enter: 13, ArrowLeft: 37, ArrowRight: 39, Home: 36, End: 35,
    ArrowUp: 38, ArrowDown: 40, PageUp: 33, PageDown: 34 }
  const key = async (key, modifiers = 0) => {
    const init = { key, modifiers, code: key === ' ' ? 'Space' : key, windowsVirtualKeyCode: codes[key] }
    await send('Input.dispatchKeyEvent', { type: 'keyDown', ...init, text: key === ' ' ? key : key === 'Enter' ? '\r' : undefined })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...init })
    await tick()
  }
  const file = async (selector, files) => {
    const root = await send('DOM.getDocument')
    const { nodeId } = await send('DOM.querySelector', { nodeId: root.root.nodeId, selector })
    // Chromium will report a size but refuse reads for non-canonical paths containing "..".
    await send('DOM.setFileInputFiles', { nodeId, files: files.map(path => realpathSync(path)) })
  }
  let pressed = false
  const mouse = async (type, x, y) => {
    if (type !== 'mouseMoved') pressed = type === 'mousePressed'
    await send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !pressed ? 'none' : 'left',
      buttons: pressed ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1 })
  }
  const clickAt = async (x, y) => { await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); await tick() }
  const point = async selector => {
    const xy = await js(`(() => {
      const el = ${node(selector)}
      if (!el || el.disabled) return null
      el.scrollIntoView({ block: "nearest", inline: "nearest" })
      const r = el.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2
      return r.width && r.height && el.contains(document.elementFromPoint(x, y)) ? [x, y] : null
    })()`)
    assert.ok(xy, 'Unavailable control ' + selector)
    return xy
  }
  const pointerClick = async selector => clickAt(...await point(selector))
  const touch = async (x, y) => {
    await send('Emulation.setTouchEmulationEnabled', { enabled: true })
    try {
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await tick()
    } finally { await send('Emulation.setTouchEmulationEnabled', { enabled: false }) }
  }
  const rect = selector => js(`${node(selector)}.getBoundingClientRect().toJSON()`)
  const seek = async fraction => {
    await js(`{const s=document.getElementById('seek');s.value=Number(s.min)+(Number(s.max)-Number(s.min))*${fraction};s.dispatchEvent(new Event('input'))}`)
    await tick()
  }
  return { check, tick, node, click, select, resize, key, file, mouse, clickAt, point, pointerClick, touch, rect, seek }
}

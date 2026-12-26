/** Shared local origin and Chromium controls for offline and live verification. */
import { once } from 'node:events'
import { createServer } from 'node:http'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { until } from './chrome.mjs'

export async function viewerServer(packed) {
  const server = createServer((req, res) => {
    const path = req.url.split('?')[0]
    if (packed && path === '/sample.vrfview.json.gz') {
      res.setHeader('Content-Type', 'application/gzip')
      res.end(packed)
    } else {
      const file = path === '/' ? 'index.html' : path.slice(1)
      if (!/^[a-z0-9-]+\.(?:html|js|css)$/.test(file) || !existsSync(join('dist', file))) { res.writeHead(404); res.end(); return }
      const mime = { html: 'text/html', css: 'text/css', js: 'text/javascript' }[file.split('.')[1]]
      res.setHeader('Content-Type', mime)
      res.end(readFileSync(join('dist', file)))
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
  const resize = async (width, height) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
    await tick()
  }
  const key = async key => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key })
    await tick()
  }
  const file = async (selector, files) => {
    const root = await send('DOM.getDocument')
    const { nodeId } = await send('DOM.querySelector', { nodeId: root.root.nodeId, selector })
    // Chromium will report a size but refuse reads for non-canonical paths containing "..".
    await send('DOM.setFileInputFiles', { nodeId, files: files.map(path => realpathSync(path)) })
  }
  const mouse = async (type, x, y) => {
    await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 })
  }
  const clickAt = async (x, y) => { await mouse('mousePressed', x, y); await mouse('mouseReleased', x, y); await tick() }
  const rect = selector => js(`${node(selector)}.getBoundingClientRect().toJSON()`)
  const seek = async fraction => {
    await js(`{const s=document.getElementById('seek');s.value=Number(s.min)+(Number(s.max)-Number(s.min))*${fraction};s.dispatchEvent(new Event('input'))}`)
    await tick()
  }
  return { check, tick, node, click, select, resize, key, file, mouse, clickAt, rect, seek }
}

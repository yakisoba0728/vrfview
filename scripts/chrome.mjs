/** Minimal CDP client using the WebSocket and fetch built into Node 22+. */
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

export async function until(predicate, label, timeout = 15000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await predicate()) return
    await wait(60)
  }
  throw new Error('Timed out waiting for ' + label)
}

export async function chromium(profile) {
  const portFile = join(profile, 'DevToolsActivePort')
  const chrome = spawn(process.env.CHROMIUM_PATH || 'chromium', [
    '--headless', '--disable-background-networking', '--disable-extensions', '--no-default-browser-check',
    '--no-first-run', '--disable-component-update', '--disable-sync', '--disable-dev-shm-usage',
    '--disable-gpu', '--hide-scrollbars', '--remote-debugging-port=0', '--user-data-dir=' + profile,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] })
  let failure = '', loadError
  chrome.on('error', e => { loadError = e })
  chrome.stderr.on('data', data => { failure = (failure + data).slice(-2000) })
  const closed = once(chrome, 'close').catch(() => {})
  async function stop() {
    if (chrome.exitCode === null) chrome.kill('SIGTERM')
    await closed
  }
  try {
    await until(() => {
      if (loadError) throw loadError
      if (chrome.exitCode !== null || chrome.signalCode) throw new Error('Cannot start Chromium. ' + failure)
      return existsSync(portFile) && readFileSync(portFile, 'utf8').includes('\n')
    }, 'Chromium')
    const port = Number(readFileSync(portFile, 'utf8').split('\n')[0])
    const pages = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json()
    const socket = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl)
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true })
      socket.addEventListener('error', reject, { once: true })
    })
    const pending = new Map(), listeners = new Map()
    let serial = 0
    function on(method, handler) { listeners.set(method, handler) }
    socket.addEventListener('message', ({ data }) => {
      const message = JSON.parse(data)
      if (message.id !== undefined) {
        const callback = pending.get(message.id)
        pending.delete(message.id)
        callback?.(message)
      } else listeners.get(message.method)?.(message.params)
    })
    function send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = ++serial
        const timer = setTimeout(() => { pending.delete(id); reject(new Error('No CDP response for ' + method)) }, 30000)
        pending.set(id, ({ result, error }) => {
          clearTimeout(timer)
          if (error) reject(new Error(method + ' · ' + error.message))
          else resolve(result)
        })
        socket.send(JSON.stringify({ id, method, params }))
      })
    }
    async function evaluate(expression) {
      const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
      if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
      return result.value
    }
    async function close() {
      socket.close()
      await stop()
    }
    return { send, on, evaluate, close }
  } catch (e) {
    await stop()
    throw e
  }
}

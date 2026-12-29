import type { Decoder } from './types.js'

/** Only this worker may load the local binding and its fixed binary. */
export async function loadDecoder(): Promise<Decoder> {
  const binding = await import('./binding.js')
  if (!binding.installed) throw 'module'
  const url = new URL('../wasm/vrfkit_wasm_bg.wasm', import.meta.url)
  const path = location.pathname.replace(/\/wasm-drop\/decode-worker\.js$/, '/wasm/vrfkit_wasm_bg.wasm')
  if (url.origin !== location.origin || !/^https?:$/.test(url.protocol) || url.pathname !== path ||
    url.username || url.password || url.search || url.hash) throw 'module'
  const response = await fetch(url, {
    mode: 'same-origin', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
  })
  if (response.status !== 200 || response.url !== url.href || response.redirected ||
    response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/wasm') throw 'module'
  const { memory } = await binding.default({ module_or_path: response })
  if (binding.abi_version() !== 1 || !(memory instanceof WebAssembly.Memory) ||
    !(memory.buffer instanceof ArrayBuffer) || typeof binding.convert_vrf_to_vrfview_json !== 'function') throw 'module'
  return { memory, convert: binding.convert_vrf_to_vrfview_json }
}

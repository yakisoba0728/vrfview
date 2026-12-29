/** Optional, offline packaging. The operator pins the reviewed build.json digest independently. */
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'

const policy = JSON.parse(readFileSync(new URL('browser-policy.json', import.meta.url), 'utf8'))
const binding = 'vrfkit_wasm.js', binary = 'vrfkit_wasm_bg.wasm'
const notices = ['LICENSE', 'NOTICE.md', 'THIRD-PARTY-NOTICES.md', 'vendor/oozextract/LICENSE']
const files = ['package.json', 'browser-policy.json', binding, binary, 'vrfkit_wasm.d.ts', binary + '.d.ts', ...notices]
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const matches = (value, fields) => Object.entries(fields).every(([key, field]) => value?.[key] === field)
function ensure(ok) {
  if (!ok) throw new Error('Invalid optional decoder package, policy, notices or build digest')
}

function packageFiles(directory) {
  const result = new Map()
  function scan(name) {
    const path = join(directory, name)
    const stat = lstatSync(path)
    if (['', 'vendor', 'vendor/oozextract'].includes(name)) {
      ensure(stat.isDirectory())
      for (const child of readdirSync(path)) scan(name ? name + '/' + child : child)
      return
    }
    ensure((name === 'build.json' || files.includes(name)) && stat.isFile() && stat.size > 0 && stat.size < 32 * 1024 * 1024)
    result.set(name, readFileSync(path))
  }
  scan('')
  ensure(result.size === files.length + 1)
  return result
}

export function verifyDecoder(directory, digest) {
  if (!directory && !digest) return
  ensure(directory && /^[a-f0-9]{64}$/.test(digest))
  const data = packageFiles(directory)
  ensure(hash(data.get('build.json')) === digest)
  const build = JSON.parse(data.get('build.json'))
  const identity = JSON.parse(data.get('package.json'))
  const version = policy.vrfkitVersion
  ensure(matches(build, { schema: 1, abi: 1, bundleVersion: 1, version, sampleHz: 12, redaction: 'strict',
    target: 'wasm32-unknown-unknown', policyVersion: 1, memoryMaxPages: 4096, profile: 'release',
    toolchain: '1.86.0', wasmBindgen: '0.2.126', wasmBindgenCli: '0.2.126', binaryen: '123',
    optLevel: 3, wasmOpt: '-O3', lto: 'fat', panic: 'abort' }) && /^[a-f0-9]{40}$/.test(build.commit) &&
    /^[a-f0-9]{64}$/.test(build.cargoLockSha256) && (build.tag === null || build.tag === 'v' + version))
  ensure(isDeepStrictEqual(identity, { name: '@vrfkit/browser', version, type: 'module', private: true,
    license: 'Apache-2.0', main: './' + binding, types: './vrfkit_wasm.d.ts' }))
  ensure(isDeepStrictEqual(JSON.parse(data.get('browser-policy.json')), policy))
  ensure(isDeepStrictEqual(Object.keys(build.files).sort(), [...files].sort()))
  for (const name of files) {
    const bytes = data.get(name)
    ensure(matches(build.files[name], { bytes: bytes.length, sha256: hash(bytes) }))
  }
  for (const name of notices) ensure(data.get(name).toString().trim().length > 100)
  const glue = data.get(binding).toString(), types = data.get('vrfkit_wasm.d.ts').toString().replace(/\s+/g, ' ')
  ensure(!/https?:|\b(?:eval|Function|import|Worker|WebSocket|XMLHttpRequest)\s*\(|\bimport\s+/.test(glue))
  ensure(glue.match(/\bfetch\s*\(/g)?.length === 1 && glue.includes('fetch(module_or_path)'))
  ensure(types.includes('function abi_version(): number;') &&
    /function convert_vrf_to_vrfview_json\( ?fileBytes: number, readAt: ReadAt, progress: Progress, redact\?: true ?\): Uint8Array;/.test(types) &&
    types.includes('type ReadAt = (offset: number, length: number) => Uint8Array;') &&
    types.includes('type Progress = (phase: 1 | 2 | 3, done: number, total: number) => void;') &&
    types.includes('readonly memory: WebAssembly.Memory;') && types.includes('): Promise<InitOutput>;') &&
    types.includes('{ module_or_path: InitInput | Promise<InitInput> }'))
  ensure(WebAssembly.validate(data.get(binary)))
  return data
}

export function installDecoder(dest, data, html) {
  const write = (file, bytes) => {
    const path = join(dest, file)
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, bytes)
  }
  write('wasm-drop/policy.js', 'export default ' + JSON.stringify(policy) + '\n')
  const exports = data ? "export { default, abi_version, convert_vrf_to_vrfview_json } from '../wasm/vrfkit_wasm.js'\n" : ''
  write('wasm-drop/binding.js', exports + 'export const installed = ' + !!data + '\n')
  if (data) {
    for (const name of [binding, binary]) write('wasm/' + name, data.get(name))
    for (const name of notices) write('licenses/vrfkit/' + name, data.get(name))
  }
  const link = '<a href="./licenses/vrfkit/THIRD-PARTY-NOTICES.md" target="_blank" rel="noreferrer" data-i18n="rawNotices"></a>'
  write('index.html', html.replace('<!-- decoder-notices -->', data ? ' · ' + link : ''))
}

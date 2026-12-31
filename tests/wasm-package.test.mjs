import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { decoderForBuild, installDecoder, verifyDecoder } from '../scripts/decoder.mjs'
import policy from '../dist/wasm-drop/policy.js'

const hash = data => createHash('sha256').update(data).digest('hex')
function temp(ctx) {
  const dir=mkdtempSync(join(tmpdir(),'viewer-package-'))
  ctx.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}
const bytes = name => readFileSync(new URL('../'+name,import.meta.url))
const decl = `
  export type ReadAt = (offset: number, length: number) => Uint8Array;
  export type Progress = (phase: 1 | 2 | 3, done: number, total: number) => void;
  export function convert_vrf_to_vrfview_json(fileBytes: number, readAt: ReadAt, progress: Progress, redact?: true): Uint8Array;
  export function abi_version(): number;
  export interface InitOutput { readonly memory: WebAssembly.Memory; }
  export default function init(options: { module_or_path: InitInput | Promise<InitInput> }): Promise<InitOutput>;`
const notices = ['LICENSE','NOTICE.md','vendor/oozextract/LICENSE','THIRD-PARTY-NOTICES.md']
function sample(ctx,edit=()=>{}) {
  const root=temp(ctx), version=policy.vrfkitVersion
  const pkg={name:'@vrfkit/browser',version,license:'Apache-2.0',private:true,type:'module',
    main:'./vrfkit_wasm.js',types:'./vrfkit_wasm.d.ts'}
  const build={schema:1,abi:1,bundleVersion:1,version,sampleHz:12,redaction:'strict',
    target:'wasm32-unknown-unknown',policyVersion:1,memoryMaxPages:4096,profile:'release',
    toolchain:'1.86.0',wasmBindgen:'0.2.126',wasmBindgenCli:'0.2.126',binaryen:'123',
    optLevel:3,wasmOpt:'-O3',lto:'fat',panic:'abort',commit:'a'.repeat(40),cargoLockSha256:hash('test'),tag:null,files:{}}
  const files={
    'browser-policy.json':bytes('scripts/browser-policy.json'),
    'vrfkit_wasm.js':'export const load = module_or_path => fetch(module_or_path)',
    'vrfkit_wasm.d.ts':decl, 'vrfkit_wasm_bg.wasm.d.ts':'export {}',
    'vrfkit_wasm_bg.wasm':Buffer.from([0,97,115,109,1,0,0,0]),
  }
  for(const key of notices) files[key]=bytes('LICENSE')
  edit({pkg,build,files})
  files['package.json']=JSON.stringify(pkg)
  mkdirSync(join(root,'vendor/oozextract'),{recursive:true})
  for(const [file,content] of Object.entries(files)){
    writeFileSync(join(root,file),content)
    build.files[file]={bytes:Buffer.byteLength(content),sha256:hash(content)}
  }
  const manifest=JSON.stringify(build)
  writeFileSync(join(root,'build.json'),manifest)
  return [root,hash(manifest)]
}

test('the offline default installs the pinned browser release, original notices and no other package files', ctx=>{
  const root=temp(ctx), data=decoderForBuild({})
  assert.equal(data.size,11)
  assert.equal(JSON.parse(data.get('build.json')).commit,'e96b16d251c6ae912751be2aee274c37d632c62f')
  assert.deepEqual(data.get('browser-policy.json'),bytes('scripts/browser-policy.json'))
  installDecoder(root,data,bytes('web/index.html').toString())
  assert.match(readFileSync(join(root,'wasm-drop/binding.js'),'utf8'),/export const installed = true/)
  assert.deepEqual(readdirSync(join(root,'wasm')).sort(),['vrfkit_wasm.js','vrfkit_wasm_bg.wasm'])
  for (const name of ['vrfkit_wasm.js','vrfkit_wasm_bg.wasm']) {
    assert.deepEqual(readFileSync(join(root,'wasm',name)),bytes('vendor/vrfkit-wasm/'+name))
  }
  for (const name of notices) assert.deepEqual(readFileSync(join(root,'licenses/vrfkit',name)),data.get(name))
})

test('explicitly disabling the decoder emits an unavailable binding and omits optional notice links', ctx=>{
  const root=temp(ctx)
  const data=decoderForBuild({VRFVIEW_WASM_DISABLE:'1'})
  assert.equal(data,undefined)
  installDecoder(root,data,bytes('web/index.html').toString())
  assert.equal(readFileSync(join(root,'wasm-drop/binding.js'),'utf8'),'export const installed = false\n')
  assert.doesNotMatch(readFileSync(join(root,'index.html'),'utf8'),/licenses\/vrfkit/)
  assert.ok(!existsSync(join(root,'wasm')))
})

test('overrides require the reviewed package and its independent digest together', ctx=>{
  const [directory,digest]=sample(ctx)
  const env={VRFVIEW_WASM_DIR:directory,VRFVIEW_WASM_BUILD_SHA256:digest}
  assert.deepEqual(decoderForBuild(env),verifyDecoder(directory,digest))
  for (const bad of [{VRFVIEW_WASM_DIR:directory},{VRFVIEW_WASM_BUILD_SHA256:digest},
    {VRFVIEW_WASM_DIR:'',VRFVIEW_WASM_BUILD_SHA256:''},{...env,VRFVIEW_WASM_BUILD_SHA256:'0'.repeat(64)}]) {
    assert.throws(()=>decoderForBuild(bad))
  }
})

test('an independently pinned local package copies only the reviewed modules and original notices', ctx=>{
  const [root,hash]=sample(ctx),dest=temp(ctx)
  const data=verifyDecoder(root,hash)
  installDecoder(dest,data,bytes('web/index.html').toString())
  assert.deepEqual(readdirSync(join(dest,'wasm')).sort(),['vrfkit_wasm.js','vrfkit_wasm_bg.wasm'])
  assert.match(readFileSync(join(dest,'index.html'),'utf8'),/\.\/licenses\/vrfkit\/THIRD-PARTY-NOTICES\.md/)
  for(const file of notices) assert.deepEqual(readFileSync(join(dest,'licenses/vrfkit',file)),data.get(file))
  assert.throws(()=>verifyDecoder(root,'x'.repeat(64)))
  assert.throws(()=>verifyDecoder(root))
  assert.throws(()=>verifyDecoder(undefined,hash))
  writeFileSync(join(root,'NOTICE.md'),'modified')
  assert.throws(()=>verifyDecoder(root,hash))
})

test('incomplete packages, symlinks, script hooks, policy drift, broken bindings and unreviewed files fail closed', ctx=>{
  for(const edit of [
    ({build})=>{build.abi=2}, ({pkg})=>{pkg.scripts={}}, ({files})=>{files['browser-policy.json']='{}'},
    ({files})=>{files['vrfkit_wasm.d.ts']=decl.replace('true','boolean')},
    ({files})=>{files['vrfkit_wasm_bg.wasm']='broken'}, ({files})=>{files['vrfkit_wasm.js']+=';eval("")'},
    ({files})=>{files['vrfkit_wasm.js']+=';fetch("/")'}, ({files})=>{files['extra.txt']='extra'},
    ...notices.map(name=>({files})=>{delete files[name]}),
  ]) assert.throws(()=>verifyDecoder(...sample(ctx,edit)))
  const [root,hash]=sample(ctx)
  rmSync(join(root,'LICENSE'))
  symlinkSync('NOTICE.md',join(root,'LICENSE'))
  assert.throws(()=>verifyDecoder(root,hash))
})

test('only the loader fetches a fixed module and only A imports the loader', ()=>{
  const raw=new URL('../src/wasm-drop/',import.meta.url)
  for(const file of readdirSync(raw)){
    const code=readFileSync(new URL(file,raw),'utf8')
    assert.equal((code.match(/\bfetch\s*\(/g)??[]).length,Number(file==='module.ts'))
    if(file!=='decode-worker.ts') assert.doesNotMatch(code,/import\(['"]\.\/module\.js/)
    assert.doesNotMatch(code,/localStorage|indexedDB|XMLHttpRequest|WebSocket|console\.|sendBeacon|importScripts/)
  }
  const loader=readFileSync(new URL('module.ts',raw),'utf8')
  assert.match(loader,/new URL\('\.\.\/wasm\/vrfkit_wasm_bg\.wasm', import.meta.url\)/)
  assert.match(loader,/mode: 'same-origin', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer'/)
})

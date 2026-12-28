import { installDecoder, verifyDecoder } from './decoder.mjs'
import { execFileSync } from 'node:child_process'
import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

const decoder = verifyDecoder(process.env.VRFVIEW_WASM_DIR, process.env.VRFVIEW_WASM_BUILD_SHA256)
rmSync('dist', { recursive: true, force: true })
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc'], { stdio: 'inherit' })
const classes = JSON.parse(readFileSync('python/vrfview_bridge/classes.json', 'utf8'))
writeFileSync('dist/classes.js', 'export default ' + JSON.stringify(classes) + '\n')
installDecoder('dist', decoder, readFileSync('web/index.html', 'utf8'))
copyFileSync('web/style.css', 'dist/style.css')
for (const file of ['LICENSE', 'NOTICE.md']) copyFileSync(file, 'dist/' + file)

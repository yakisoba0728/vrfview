import { execFileSync } from 'node:child_process'
import { copyFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

rmSync('dist', { recursive: true, force: true })
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc'], { stdio: 'inherit' })
const classes = JSON.parse(readFileSync('python/vrfview_bridge/classes.json', 'utf8'))
writeFileSync('dist/classes.js', 'export default ' + JSON.stringify(classes) + '\n')
for (const file of ['index.html', 'style.css']) copyFileSync('web/' + file, 'dist/' + file)
for (const file of ['LICENSE', 'NOTICE.md']) copyFileSync(file, 'dist/' + file)

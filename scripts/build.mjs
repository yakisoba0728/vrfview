import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'

rmSync('dist', { recursive: true, force: true })
execFileSync(process.execPath, ['node_modules/typescript/bin/tsc'], { stdio: 'inherit' })
const classes = JSON.parse(readFileSync('python/vrfview_bridge/classes.json', 'utf8'))
writeFileSync('dist/classes.js', 'export default ' + JSON.stringify(classes) + '\n')
for (const file of ['index.html', 'style.css']) copyFileSync('web/' + file, 'dist/' + file)
for (const file of ['LICENSE', 'NOTICE.md']) copyFileSync(file, 'dist/' + file)
// A mounted local map pack can replace this empty directory at serve time.
// Standard 3D discovery returns an empty catalogue without a missing-resource error.
mkdirSync('dist/maps-3d')
writeFileSync('dist/maps-3d/maps-manifest.json', '{"maps":[]}\n')

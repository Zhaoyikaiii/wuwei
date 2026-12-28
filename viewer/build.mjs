import {build} from 'esbuild'
import {createHash} from 'node:crypto'
import {readFileSync, readdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {copyFile, mkdir} from 'node:fs/promises'
import {buildDarkline} from './darkline/build.mjs'

const desktop = process.argv.includes('--desktop')
const dist = desktop ? 'dist-desktop' : 'dist'
const assets = join(dist, 'assets')
await mkdir(assets, {recursive: true})
buildDarkline(assets)
const result = await build({
  entryPoints: {app: 'src/index.tsx', globalLayout: 'src/globalLayout.worker.ts',
    ...(!desktop && {notificationWorker: 'src/notificationWorker.js'})},
  outdir: assets,
  bundle: true,
  splitting: true,
  loader: {'.woff': 'file', '.woff2': 'file', '.ttf': 'file'},
  minify: true,
  format: 'esm',
  target: 'es2022',
  define: {
    'process.env.NODE_ENV': '"production"',
    // An HTTPS client window also has a MyGo runtime, but no local bindings.
    ...(!desktop && {'globalThis.mygo': 'undefined'}),
    // Production serves /api beside the viewer. start.mjs supplies the separate development server.
    WUWEI_API_ORIGIN: JSON.stringify(desktop ? '' : (process.env.WUWEI_API_ORIGIN?.replace(/\/$/, '') ?? '')),
  },
  metafile: true,
  legalComments: 'linked',
  logLevel: 'info',
})
await copyFile('wuwei.svg', join(assets, 'wuwei.svg'))
const index = join(dist, 'index.html')
if (desktop) {
  await copyFile('index.html', index)
} else {
  const version = createHash('sha256').update(readFileSync(join(assets, 'app.js'))).digest('hex').slice(0, 12)
  const html = readFileSync('index.html', 'utf8')
  writeFileSync(index, html.replace('src="./assets/app.js"', `src="./assets/app.js?v=${version}"`))
}

const packages = new Set()
for (const output of Object.values(result.metafile.outputs)) {
  for (const [file, input] of Object.entries(output.inputs)) {
    if (!input.bytesInOutput || !file.includes('node_modules/')) continue
    const parts = file.split('/'), i = parts.lastIndexOf('node_modules')
    packages.add(parts.slice(0, i + (parts[i + 1].startsWith('@') ? 3 : 2)).join('/'))
  }
}
const sections = [...packages].map((dir) => {
  const {name, version, license} = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  const id = name + '@' + version
  const files = readdirSync(dir).filter((f) => /^(licen[cs]e|notice|copying)(\.|$)/i.test(f)).sort()
  const notices = files.map((f) => readFileSync(join(dir, f), 'utf8').trimEnd())
  if (!files.some((f, i) => !/^notice/i.test(f) && notices[i])) {
    if (name !== 'use-composed-ref' || version !== '1.4.0' || license !== 'MIT') {
      throw new Error('Missing license file for ' + id)
    }
    notices.unshift(readFileSync(new URL('./THIRD-PARTY-NOTICES-EXTRA.txt', import.meta.url), 'utf8').trimEnd())
  }
  return id + '\n\n' + notices.join('\n\n')
}).sort()
writeFileSync(join(assets, 'THIRD-PARTY-LICENSES.txt'), 'Third-party licenses for Wuwei Local Web\n\n' + sections.join('\n\n' + '='.repeat(72) + '\n\n') + '\n')

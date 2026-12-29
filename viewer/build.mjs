import {build} from 'esbuild'
import {createHash} from 'node:crypto'
import {readFileSync, readdirSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {copyFile, mkdir} from 'node:fs/promises'
import {buildDarkline} from './darkline/build.mjs'

const desktop = process.argv.includes('--desktop')
const dist = desktop ? 'dist-desktop' : process.env.WUWEI_WEB_OUTDIR || 'dist'
const assets = join(dist, 'assets')
await mkdir(assets, {recursive: true})
const reader = buildDarkline(assets, desktop)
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
    WUWEI_PDF_ASSETS: JSON.stringify('./assets/' + reader + '/'),
  },
  metafile: true,
  legalComments: 'linked',
  logLevel: 'info',
})
await copyFile('wuwei.svg', join(assets, 'wuwei.svg'))
await copyFile('art/agent-portraits.webp', join(assets, 'agent-portraits.webp'))
const index = join(dist, 'index.html')
if (desktop) {
  await copyFile('index.html', index)
} else {
  const html = readFileSync('index.html', 'utf8')
  writeFileSync(index, html.replace(/\.\/assets\/(app\.(?:js|css))"/g, (url, file) => {
    const version = createHash('sha256').update(readFileSync(join(assets, file))).digest('hex').slice(0, 12)
    return url.slice(0, -1) + '?v=' + version + '"'
  }))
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
  const {name, version} = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  const id = name + '@' + version
  const files = readdirSync(dir).filter((f) => /^(licen[cs]e|notice|copying)(\.|$)/i.test(f)).sort()
  const notices = files.map((f) => readFileSync(join(dir, f), 'utf8').trimEnd())
  if (!files.some((f, i) => !/^notice/i.test(f) && notices[i])) {
    throw new Error('Missing license file for ' + id)
  }
  return id + '\n\n' + notices.join('\n\n')
}).sort()
for (const font of ['inter', 'geist-mono']) {
  sections.push(font + '\n\n' + readFileSync(join('src/fonts', font + '-LICENSE.txt'), 'utf8').trimEnd())
}
writeFileSync(join(assets, 'THIRD-PARTY-LICENSES.txt'), 'Third-party licenses for Wuwei Local Web\n\n' + sections.join('\n\n' + '='.repeat(72) + '\n\n') + '\n')

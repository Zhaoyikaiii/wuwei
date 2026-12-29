import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync, copyFileSync, readdirSync, renameSync, rmSync, statSync} from 'node:fs'
import {constants, gzipSync, zstdCompressSync} from 'node:zlib'
import {join, resolve} from 'node:path'

const rev = 'cfb2ce39fa9278f567c508d6320617edb2903108'
const source = resolve('../build/darkline-src')
const target = resolve('../build/pdf-target')
const run = (bin, args, opts) => execFileSync(bin, args, {stdio: 'inherit', ...opts})

export function buildDarkline(assets, desktop) {
  if (desktop) {
    buildReader(join(assets, 'darkline'))
    return 'darkline'
  }
  // Frame, worker and WASM bindings use relative imports. Version them together
  // so a cached module can never pick up another release's binary.
  const out = mkdtempSync(join(assets, '.darkline-'))
  try {
    buildReader(out)
    const hash = createHash('sha256')
    for (const path of readdirSync(out, {recursive: true}).sort()) {
      const file = join(out, path)
      if (statSync(file).isFile()) {
        hash.update(path.replaceAll('\\', '/')).update('\0').update(createHash('sha256').update(readFileSync(file)).digest())
      }
    }
    const name = 'dist-darkline-' + hash.digest('hex').slice(0, 16)
    const target = join(assets, name)
    if (!existsSync(target)) {
      const file = join(out, 'reader_bg.wasm')
      const bytes = readFileSync(file)
      writeFileSync(file + '.gz', gzipSync(bytes, {level: 9}))
      writeFileSync(file + '.zst', zstdCompressSync(bytes, {params: {[constants.ZSTD_c_compressionLevel]: 15}}))
      chmodSync(out, 0o755)
      renameSync(out, target)
    }
    return name
  } finally {
    rmSync(out, {recursive: true, force: true})
  }
}

function buildReader(out) {
  mkdirSync(out, {recursive: true})
  if (!existsSync(source)) {
    run('git', ['init', source])
    run('git', ['-C', source, 'fetch', '--depth=1', 'https://github.com/anomalyco/darkline.git', rev])
    run('git', ['-C', source, 'checkout', '--detach', rev])
  }
  if (execFileSync('git', ['-C', source, 'rev-parse', 'HEAD'], {encoding: 'utf8'}).trim() !== rev)
    throw Error('Expected Darkline ' + rev + ' in ' + source)
  run('cargo', ['build', '--locked', '--release', '--target', 'wasm32-unknown-unknown', '--target-dir', target, '--manifest-path', 'darkline/Cargo.toml'], {
    env: {...process.env, RUSTFLAGS: '-C target-feature=+simd128'},
  })
  const local = resolve('../build/pdf-tools/bin', process.platform === 'win32' ? 'wasm-bindgen.exe' : 'wasm-bindgen')
  run(process.env.WASM_BINDGEN || (existsSync(local) ? local : 'wasm-bindgen'), [
    '--target', 'web', '--no-typescript', '--out-dir', out, '--out-name', 'reader',
    join(target, 'wasm32-unknown-unknown/release/wuwei_pdf.wasm'),
  ])

  // Darkline scripts/web.sh packs the standard fonts in StandardFont order.
  const fonts = ['Sans', 'Fixed', 'Serif'].flatMap(face => ['', 'Bold', 'Italic', 'BoldItalic'].map(style => face + style))
    .concat('Dingbats', 'Symbol').map(name => readFileSync(join(source, 'vendor/hayro-font/assets/Foxit' + name + '.pfb')))
  const header = Buffer.alloc(4 + 4 * fonts.length)
  header.write('DLF1')
  fonts.forEach((data, i) => header.writeUInt32LE(data.length, 4 + 4 * i))
  writeFileSync(join(out, 'standard-fonts.bin'), Buffer.concat([header, ...fonts]))
  for (const [file, dest] of [
    ['vendor/hayro-cmap/assets/cmaps.brotli', 'cmaps.brotli'],
    ['vendor/hayro-cmap/assets/LICENSE.txt', 'LICENSE-cmaps.txt'],
    ['vendor/hayro-font/assets/LICENSE_FOXIT', 'LICENSE-fonts.txt'],
    ['LICENSE-MIT', 'LICENSE-darkline.txt'],
  ]) copyFileSync(join(source, file), join(out, dest))
  copyFileSync('darkline/index.worker.js', join(out, 'index.worker.js'))
  copyFileSync('darkline/frame.html', join(out, 'frame.html'))
}

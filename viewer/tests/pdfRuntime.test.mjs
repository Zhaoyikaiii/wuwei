import assert from 'node:assert/strict'
import test from 'node:test'
import {loadPdfRuntime} from '../src/pdfRuntime.ts'

// 一个空模块即可验证跨阅读器的编译复用，无需在单元测试里构建 Darkline。
const wasm = Uint8Array.of(0,97,115,109,1,0,0,0)
globalThis.document = {baseURI:'https://reader.test/viewer/index.html'}

test('并发阅读器只编译一次，首次加载失败后允许重试，每个阅读器有独立的实例', async t => {
  const requests = []
  let unavailable = true
  t.mock.method(globalThis, 'fetch', async url => {
    requests.push(url.pathname)
    if (unavailable) return new Response(null, {status:503})
    if (url.pathname.endsWith('.wasm')) return new Response(wasm, {headers:{'Content-Type':'application/wasm'}})
    return new Response(Uint8Array.of(url.pathname.endsWith('.bin') ? 1 : 2))
  })
  await assert.rejects(loadPdfRuntime(), /reader_bg.wasm · 503/)
  unavailable = false
  requests.length = 0
  const [first, second] = await Promise.all([loadPdfRuntime(), loadPdfRuntime()])
  assert.equal(first, second)
  assert.equal(await loadPdfRuntime(), first)
  assert.deepEqual(requests, ['reader_bg.wasm','standard-fonts.bin','cmaps.brotli'].map(name => '/viewer/assets/darkline/' + name))
  assert.deepEqual([first.fonts[0], first.cmaps[0]], [1,2])
  assert.notEqual(await WebAssembly.instantiate(first.module), await WebAssembly.instantiate(second.module))
})

test('桌面资源没有 WASM MIME 时可通过字节数组编译', async t => {
  const {loadPdfRuntime} = await import('../src/pdfRuntime.ts?desktop')
  t.mock.method(globalThis, 'fetch', async () => new Response(wasm, {headers:{'Content-Type':'application/octet-stream'}}))
  assert.ok((await loadPdfRuntime()).module instanceof WebAssembly.Module)
})

test('prewarming shares streaming compilation with parameterized Wasm MIME and permits retry', async t => {
  const {loadPdfRuntime, warmPdfRuntime} = await import('../src/pdfRuntime.ts?stream')
  const streaming = t.mock.method(WebAssembly, 'compileStreaming')
  let broken = true
  t.mock.method(globalThis, 'fetch', async url => {
    if (!url.pathname.endsWith('.wasm')) return new Response(Uint8Array.of(1))
    const type = broken ? 'application/wasm; charset=utf-8' : 'Application/Wasm; charset=utf-8'
    return new Response(broken ? Uint8Array.of(0) : wasm, {headers:{'Content-Type':type}})
  })
  warmPdfRuntime()
  warmPdfRuntime()
  await assert.rejects(loadPdfRuntime(), WebAssembly.CompileError)
  assert.equal(streaming.mock.callCount(), 1)
  broken = false
  warmPdfRuntime()
  assert.ok((await loadPdfRuntime()).module instanceof WebAssembly.Module)
  assert.equal(streaming.mock.callCount(), 2)
})

declare const WUWEI_PDF_ASSETS: string
export const pdfAssets = typeof WUWEI_PDF_ASSETS === 'string' ? WUWEI_PDF_ASSETS : './assets/darkline/'

// 各卡片独立持有阅读器和文档。只在主窗口缓存不会变化的程序、字体和字符映射。
let runtime: ReturnType<typeof load> | undefined

async function asset(name: string) {
  const response = await fetch(new URL(pdfAssets + name, document.baseURI))
  if (!response.ok) throw Error(name + ' · ' + response.status)
  return response
}

async function compile(response: Response) {
  // 桌面资源协议不一定提供流式编译要求的 MIME 类型。
  const type = response.headers.get('content-type')
  if (WebAssembly.compileStreaming && type?.split(';', 1)[0].trim().toLowerCase() === 'application/wasm') {
    // Some engines require the exact MIME type, even for a valid Wasm stream.
    return WebAssembly.compileStreaming(type === 'application/wasm' ? response
      : new Response(response.body, {headers:{'Content-Type':'application/wasm'}}))
  }
  return WebAssembly.compile(await response.arrayBuffer())
}

// Large modules can exceed the browser's HTTP cache entry limit. Only the
// versioned web runtime goes in Cache Storage, never a PDF or a vault URL.
async function compileReader() {
  const name = 'reader_bg.wasm'
  const url = new URL(pdfAssets + name, document.baseURI)
  let cache: Cache | undefined
  if (pdfAssets.startsWith('./assets/dist-darkline-') && typeof caches !== 'undefined') {
    try {
      cache = await caches.open('wuwei.pdf-runtime.v1')
      const saved = await cache.match(url)
      if (saved) return await compile(saved)
    } catch {
      // Storage may be unavailable, or a previous download may be corrupt.
      await cache?.delete(url).catch(() => {})
    }
  }
  const response = await asset(name)
  if (!cache || response.redirected || response.status !== 200) return compile(response)
  const store = cache
  const writing = store.put(url, response.clone()).then(() => true, () => false)
  try {
    const module = await compile(response)
    if (await writing) {
      const old = await store.keys().catch(() => [])
      for (const key of old) if (key.url !== url.href) void store.delete(key).catch(() => {})
    }
    return module
  } catch (error) {
    if (await writing) await store.delete(url).catch(() => {})
    throw error
  }
}

async function bytes(name: string) {
  return new Uint8Array(await (await asset(name)).arrayBuffer())
}

async function load() {
  const [module, fonts, cmaps] = await Promise.all([compileReader(), bytes('standard-fonts.bin'), bytes('cmaps.brotli')])
  return {module, fonts, cmaps}
}

export function loadPdfRuntime() {
  return runtime ??= load().catch(error => { runtime = undefined; throw error })
}

export function warmPdfRuntime() {
  void loadPdfRuntime().catch(() => {})
}

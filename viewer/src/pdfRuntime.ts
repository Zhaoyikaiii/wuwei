// 各卡片独立持有阅读器和文档。只在主窗口缓存不会变化的程序、字体和字符映射。
let runtime: ReturnType<typeof load> | undefined

async function asset(name: string) {
  const response = await fetch(new URL('assets/darkline/' + name, document.baseURI))
  if (!response.ok) throw Error(name + ' · ' + response.status)
  return response
}

async function compileReader() {
  const response = await asset('reader_bg.wasm')
  // 桌面资源协议不一定提供流式编译要求的 MIME 类型。
  const type = response.headers.get('content-type')
  if (WebAssembly.compileStreaming && type?.split(';', 1)[0].trim().toLowerCase() === 'application/wasm') {
    // Some engines require the exact MIME type, even for a valid Wasm stream.
    return WebAssembly.compileStreaming(type === 'application/wasm' ? response
      : new Response(response.body, {headers:{'Content-Type':'application/wasm'}}))
  }
  return WebAssembly.compile(await response.arrayBuffer())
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

import {useQuery} from '@tanstack/react-query'
import {errorText, pdfBytes, pdfIndex} from './api'
import {loadPdfRuntime, pdfAssets} from './pdfRuntime'
import {tr} from './i18n'
import type {PDFJob} from './mygo'

type Batch = {pages: string[]; complete: boolean; failed: number; error?: string}

type LocalIndex = {extract(from:number, budget:number):Batch; close():void}

type PdfRuntime = Awaited<ReturnType<typeof loadPdfRuntime>>
function extract(worker: Worker, from: number, signal: AbortSignal, bytes?: Uint8Array, runtime?: PdfRuntime) {
  return new Promise<Batch | undefined>((resolve, reject) => {
    signal.throwIfAborted()
    const abort = () => { cleanup(); reject(signal.reason) }
    const timer = window.setTimeout(() => { cleanup(); reject(Error(tr('PDF 文本提取超时'))) }, 60000)
    function cleanup() {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      worker.onerror = worker.onmessage = null
    }
    signal.addEventListener('abort', abort, {once:true})
    worker.onerror = e => { cleanup(); e.preventDefault(); resolve(undefined) }
    worker.onmessage = ({data}: MessageEvent<Batch>) => {
      cleanup()
      if (data.error) reject(Error(data.error))
      else resolve(data)
    }
    try { worker.postMessage({bytes, from, runtime}, bytes ? [bytes.buffer] : []) }
    catch { cleanup(); resolve(undefined) } // Some WebViews cannot clone a compiled module.
  })
}

type Extractor = {url: URL; worker?: Worker | null}

async function indexBook(root: string, job: PDFJob, signal: AbortSignal, engine: Extractor) {
  const [file, runtime] = await Promise.all([pdfBytes(root, job.path, signal), loadPdfRuntime()])
  let bytes: Uint8Array | undefined = file
  let local: LocalIndex | undefined
  let initialize = false
  if (engine.worker === undefined) {
    try { engine.worker = new Worker(engine.url, {type:'module'}); initialize = true }
    catch { engine.worker = null } // This WebView blocks module workers.
  }
  try {
    let from = job.from, failed = 0
    for (;;) {
      signal.throwIfAborted()
      let batch = engine.worker && await extract(engine.worker, from, signal, bytes, initialize ? runtime : undefined)
      initialize = false
      if (!batch) {
        // If startup failed after transferring the buffer, read a fresh copy.
        // Yield between short batches in webviews without worker support.
        if (!local) {
          engine.worker?.terminate()
          engine.worker = null
          const {openIndex} = await import(engine.url.href)
          local = await openIndex(bytes?.length ? bytes : await pdfBytes(root,job.path,signal), runtime) as LocalIndex
        }
        await new Promise(resolve => setTimeout(resolve, 0))
        signal.throwIfAborted()
        batch = local.extract(from, 6)
      }
      bytes = undefined
      const {pages, complete} = batch
      failed += batch.failed
      await pdfIndex(root,{action:'write', path:job.path, version:job.version, from, pages, complete},signal)
      if (complete) return failed
      from += pages.length
    }
  } finally { local?.close() }
}

// One shared, cancellable queue per vault. Don't restart it on Markdown edits.
export function usePdfIndex(root: string) {
  return useQuery({
    queryKey:['pdf-index', root], enabled:!!root, retry:false, staleTime:30000,
    queryFn: async ({signal}) => {
      const {jobs} = await pdfIndex(root,{action:'scan'},signal)
      const errors: string[] = []
      // Keep one WASM runtime and font bundle per scan, not one per file.
      const engine: Extractor = {url:new URL(pdfAssets + 'index.worker.js', document.baseURI)}
      try {
        for (const job of jobs ?? []) {
          signal.throwIfAborted()
          try {
            if (await indexBook(root,job,signal,engine)) errors.push(job.path)
          } catch (e) {
            signal.throwIfAborted()
            // Discard a failed or timed-out worker before another book can
            // receive its delayed response.
            if (engine.worker) {
              engine.worker.terminate()
              engine.worker = undefined
            }
            errors.push(job.path + ' · ' + errorText(e))
          }
        }
      } finally { engine.worker?.terminate() }
      return errors.length ? tr('部分 PDF 无法建立索引 · {0}', errors.slice(0,3).join(' / ')) : ''
    },
  })
}

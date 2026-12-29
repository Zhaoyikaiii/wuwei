import init, {PdfTextIndex} from './reader.js'

let assets
export async function openIndex(bytes, runtime) {
  if (!assets) {
    await init({module_or_path: runtime.module})
    assets = runtime
  }
  const {fonts, cmaps} = assets
  const book = new PdfTextIndex(bytes, fonts, cmaps)
  const count = book.count()
  return {
    close() { book.free() },
    extract(from, budget = Infinity) {
      if (from > count || count > 1000000) throw Error('Invalid PDF page count')
      const pages = [], end = performance.now() + budget
      let size = 0, failed = 0
      do {
        try {
          const text = book.text(from + pages.length)
          if (text.length > 512000) throw Error('PDF page is too large')
          pages.push(text)
          size += text.length
        } catch {
          failed++
          pages.push('')
        }
      } while (from + pages.length <= count && pages.length < 32 && size < 512000 && performance.now() < end)
      return {pages, complete:from + pages.length > count, failed}
    },
  }
}

// Wait for the previous batch to be committed before extracting another one.
if (typeof document === 'undefined') {
  let book
  self.onmessage = async ({data: {bytes, from, runtime}}) => {
    try {
      if (bytes) {
        book?.close()
        book = undefined
        book = await openIndex(bytes, runtime)
      }
      const batch = book.extract(from)
      if (batch.complete) {
        book.close()
        book = undefined
      }
      self.postMessage(batch)
    } catch (e) { self.postMessage({error:String(e)}) }
  }
}

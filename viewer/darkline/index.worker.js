import init, {PdfTextIndex} from './reader.js'

async function load(name) {
  const response = await fetch(new URL(name, import.meta.url))
  if (!response.ok) throw Error(name + ' · ' + response.status)
  return new Uint8Array(await response.arrayBuffer())
}

let assets
export async function openIndex(bytes) {
  assets ??= Promise.all([init(), load('standard-fonts.bin'), load('cmaps.brotli')])
    .catch(e => { assets = undefined; throw e })
  const [, fonts, cmaps] = await assets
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
  self.onmessage = async ({data: {bytes, from}}) => {
    try {
      if (bytes) {
        book?.close()
        book = undefined
        book = await openIndex(bytes)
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

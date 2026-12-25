import type {PDFRequest, PDFResponse} from './mygo'
import type {PdfNavigator} from './PdfNavigation'

export type Heading = {title: string; depth: number; page?: number; top?: number}
type Destination = Heading & {page: number}

export function sectionAt<T extends Heading>(items: T[], page: number, top: number) {
  let selected: T | undefined
  for (const item of items) {
    if (!item.page || item.page > page || (item.page === page && (item.top ?? 0) > top)) continue
    if (!selected || item.page > selected.page! || (item.page === selected.page && (item.top ?? 0) >= (selected.top ?? 0))) selected = item
  }
  return selected
}

function named(items: Destination[], title: string) {
  const query = title.toLowerCase()
  const matches = items.filter(item => item.title.toLowerCase().includes(query))
  const exact = matches.filter(item => item.title.toLowerCase() === query)
  const candidates = exact.length ? exact : matches
  if (!candidates.length) throw Error('No such PDF chapter')
  if (candidates.length > 1) throw Error('Ambiguous chapter: ' + candidates.slice(0, 5).map(h => h.title).join(' / '))
  return candidates[0]
}

export async function pdfRequest(req: PDFRequest, reader: PdfNavigator, count: number, position: {page:number; top:number},
  attached: () => boolean): Promise<PDFResponse> {
  if (req.navigate && req.query) {
    const started = performance.now()
    let frame = started
    for (let n = 1; n <= count; n++) {
      if (performance.now() - frame > 6) {
        await new Promise(resolve => setTimeout(resolve, 0))
        if (!attached() || performance.now() - started > 19000) throw Error('PDF search interrupted')
        frame = performance.now()
      }
      const hit = reader.find_page(n, req.query)
      if (hit) {
        reader.show_match(n, hit.ranges[0], hit.ranges[1])
        return {page:n, end_page:n}
      }
    }
    throw Error('No matching text in this PDF')
  }
  if (req.navigate && req.page) {
    if (req.page > count) throw Error('Invalid PDF page')
    reader.jump(req.page)
    return {page:req.page, end_page:req.page}
  }

  const items = reader.outline().filter((h): h is Destination => !!h.page)
  const start = req.chapter ? named(items, req.chapter) : sectionAt(items, position.page, position.top)
  const first = start?.page ?? position.page
  // A named parent includes its descendants. Stop at the next peer or ancestor.
  const end = start && items.slice(items.indexOf(start) + 1).find(h => h.depth <= start.depth &&
    (h.page > first || (h.page === first && (h.top ?? 0) > (start.top ?? 0))))
  const last = end ? end.page - (end.top ? 0 : 1) : start ? count : first
  const page = req.page ?? first
  if (page < first || page > last) throw Error('from_page outside chapter')
  const result: PDFResponse = {chapter:start?.title, page, end_page:last}
  if (req.navigate) {
    reader.jump(first, start?.top)
    return result
  }
  result.pages = []
  for (let n = page; n <= last; n++) {
    if (n >= page + 5) { result.next_page = n; break }
    const top = n === first ? start?.top ?? 0 : 0
    const bottom = end?.page === n ? end.top! : Infinity
    result.pages.push({page:n, text:reader.section_text(n, top, bottom)})
  }
  return result
}

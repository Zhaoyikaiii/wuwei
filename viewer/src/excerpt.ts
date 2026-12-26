import type {Document} from './api'
import type {Annotation} from './mygo'
import {blockSpans, lex} from './markdown.ts'
import {frontmatter} from './vault.ts'
import {location} from './annotationModel.ts'
import {tr} from './i18n.ts'
import {marked} from 'marked'
import {pdfLink} from './pdf.ts'

export type Excerpt = {path: string; mark: Annotation; image?: string; formula?: string; result?: {label: string; text: string}}
export type Destination = {path: string; plain: boolean}
export type Section = {line: number; hash: string}

export const destinationKey = (root: string, group: string) => 'wuwei.excerpt.' + JSON.stringify([root, group])

export const excerptURL = (path: string) => path.split('/').map(s => encodeURIComponent(s).replaceAll('(', '%28').replaceAll(')', '%29')).join('/')
export function referenceQueries(pdf: string) {
  const name = pdf.split('/').at(-1)!
  return [...new Set([name, excerptURL(name)].map(s => (s + '#page=').slice(-1000)))]
}

function excerptFragment(mark: Annotation) {
  let fragment = mark.page ? '#page=' + mark.page : ''
  if (mark.page && mark.lines?.length) {
    const end = mark.lines.at(-5)!
    fragment += '&xy=' + mark.lines.slice(1, mark.area ? 5 : 3).map(n => n.toFixed(1)).join(',')
    if (end > mark.page) fragment += '&end=' + end
  }
  return fragment
}

export function formatExcerpt({path, mark, result, formula}: Excerpt, plain: boolean, imagePath?: string) {
  // Treat selected text as text, even when a PDF contains Markdown syntax.
  const escape = (text: string) => text.replace(/[\\[\]*_~<>#|$!\x60]/g, '\\$&')
  const text = mark.quote.trim().replace(/\r\n?/g, '\n')
  if (plain && !mark.area) return result ? result.text.trim() : text
  const label = escape(path.split('/').at(-1)!.replace(/\.md$/i, ''))
  const url = excerptURL(path)
  const fragment = excerptFragment(mark)
  const link = '[' + label + ' · ' + location(mark) + '](/' + url + fragment + ')'
  const image = imagePath ? '> ![](/' + excerptURL(imagePath) + ')\n>\n' : ''
  const quote = image + escape(text).split('\n').map(line => '> ' + line).join('\n') + '\n>\n> — ' + link
  // Keep generated text outside the original block so PDF matching uses only the selection.
  if (formula && !formula.includes('$$')) return quote + '\n\n$$\n' + formula + '\n$$'
  if (!result) return quote
  const body = result.text.trim().split(/\r?\n/).map(line => '> ' + escape(line)).join('\n')
  return quote + '\n\n> **' + result.label + '**\n>\n' + body
}

export function insertExcerpt(doc: Document, excerpt: string, section?: Section) {
  const {content, headings = []} = doc
  let at = content.length
  if (section) {
    const index = headings.findIndex(h => h.line === section.line)
    if (index < 0 || section.hash !== doc.content_hash) throw Error(tr('目标笔记已更改，本次未写入，请重新选择位置'))
    const next = headings.slice(index + 1).find(h => h.level <= headings[index].level)
    if (next) at = content.split('\n', next.line - 1).join('\n').length + 1
  }
  return insertAtPoint({content,at}, excerpt)
}

// Editor offsets count LF as one character. Anchor the quote between Markdown
// blocks, including when the caret sits inside a fence, table or list.
export function excerptPoint(content: string, cursor?: number) {
  const {body} = frontmatter(content)
  const header = content.slice(0, content.length - body.length)
  const text = body.replace(/\r\n/g, '\n')
  const pos = cursor === undefined ? text.length : Math.min(text.length, Math.max(0, cursor - header.replace(/\r\n/g, '\n').length))
  const tokens = lex(text)
  const block = blockSpans(text, text, tokens).find((span,i) =>
    span && tokens[i].type !== 'space' && span.start <= pos && span.end >= pos)
  const line = text.slice(0, block?.end ?? pos).split('\n').length
  const at = Math.min(content.length, header.length + body.split('\n', line).join('\n').length + 1)
  return {content, at, line:header.split('\n').length - 1 + line}
}

export function insertAtPoint(point: {content:string; at:number}, excerpt: string) {
  const {content, at} = point
  const newline = content.includes('\r\n') ? '\r\n' : '\n'
  const before = content.slice(0,at), after = content.slice(at)
  const gap = !before || before === '\uFEFF' || /\n[ \t]*\r?\n$/.test(before) ? '' : before.endsWith('\n') ? newline : newline + newline
  const head = before + gap + excerpt.replace(/\r?\n/g, newline) + newline
  const tail = after && !/^\r?\n/.test(after) ? newline + after : after
  return {content:head + tail, at:head.length, line:head.split('\n').length - 1}
}

// A collection only inserts text. Keep its offsets, not a copy of the note per drag.
type Insertion = {at:number; line:number; length:number; previous?:Insertion}
export type CollectionPoint = ReturnType<typeof excerptPoint> & {previous?: Insertion}

export function collectExcerpt(point: CollectionPoint, text: string): CollectionPoint {
  const next = insertAtPoint(point, text)
  const {at, line, previous} = point
  return {...next, previous:{at, line, length:next.content.length - point.content.length, previous}}
}

export function undoExcerpt({content, previous: last}: CollectionPoint): CollectionPoint | undefined {
  if (!last) return
  const {at, line, length, previous} = last
  return {at, line, previous, content:content.slice(0, at) + content.slice(at + length)}
}

// DOM offsets count UTF-16 code units. Darkline counts Unicode characters,
// ignoring whitespace introduced by Markdown and PDF line wrapping.
export function excerptRange(value: string, from = 0, to = value.length) {
  const compact = (s: string) => s.replace(/\s/gu, '')
  const start = Array.from(compact(value.slice(0, from))).length
  const end = start + Array.from(compact(value.slice(from, to))).length
  if (start >= end) return
  return {text: compact(value), start, end}
}

export function pdfExcerpt(block: Element, range?: Range) {
  const footer = block.lastElementChild
  const link = footer?.querySelector<HTMLElement>(':scope > button.reading-link')
  const target = link?.title.match(/^(.+\.pdf)#page=(\d+)$/i)
  if (!footer || !link || !target || footer.firstChild?.textContent?.trim() !== '—') return
  const body = document.createRange()
  body.selectNodeContents(block)
  body.setEndBefore(footer)
  const value = body.toString()
  let from = 0, to = value.length
  if (range) {
    if (!block.contains(range.endContainer) || footer.contains(range.startContainer)) return
    body.setEnd(range.startContainer, range.startOffset)
    from = body.toString().length
    to = Math.min(value.length, from + range.toString().length)
  }
  const excerpt = excerptRange(value, from, to)
  if (!excerpt) return
  return {...excerpt, ...pdfPosition(Number(target[2]), link.dataset.pdfSource), path: target[1], selection: !!range}
}
export type PdfExcerpt = NonNullable<ReturnType<typeof pdfExcerpt>>

function pdfPosition(page: number, fragment?: string) {
  const params = new URLSearchParams(fragment)
  const coords = params.get('xy')?.split(',').map(Number)
  const hint = coords && (coords.length === 2 || coords.length === 4) && coords.every(Number.isFinite) ? coords : []
  const last = Number(params.get('end'))
  return {page, last: Number.isSafeInteger(last) && last > page && last <= 999999999 ? last : page, hint}
}

// Use the line of this insertion even if an earlier copy has identical text.
export function insertedLink(path: string, {path:pdf, mark}: Excerpt, text: string, endLine: number): Backlink | undefined {
  if (!mark.page) return
  const quote = mark.quote.trim()
  const range = excerptRange(quote)
  if (!range) return
  return {path, pdf, quote, title:path, text:range.text, line:endLine - text.split('\n').length + 1,
    ...pdfPosition(mark.page, excerptFragment(mark).slice(1))}
}

// Use the open draft, including unsaved selections. A code example containing
// the same Markdown link isn't an excerpt.
export function existingExcerpt(doc: Document, {path, mark}: Excerpt) {
  if (!mark.page || !mark.lines?.length) return
  const fragment = excerptFragment(mark)
  if (!doc.content.includes(fragment + ')')) return
  const {last, hint} = pdfPosition(mark.page, fragment.slice(1))
  const quote = mark.quote.trim().replace(/\r\n?/g, '\n')
  return pdfReferences(doc, path).excerpts.find(link =>
    link.page === mark.page && link.last === last && link.quote === quote &&
    link.hint.length === hint.length && hint.every((v,i) => v === link.hint[i]))
}

// Only quotes get text overlays. Ordinary citations still belong in the chapter list.
export function pdfReferences(doc: Pick<Document, 'path' | 'title' | 'content'>, pdf: string) {
  const {body} = frontmatter(doc.content)
  const tokens = lex(body), spans = blockSpans(doc.content, body, tokens)
  const prefix = '/' + excerptURL(pdf) + '#page='
  const excerpts = tokens.flatMap((t, i) => {
    const span = spans[i]
    if (t.type !== 'blockquote' || !span) return []
    const footer = t.tokens?.at(-1)
    if (footer?.type !== 'paragraph' || !footer.text.startsWith('— [')) return []
    const link = footer.tokens?.at(-1)
    if (link?.type !== 'link' || !link.href.startsWith(prefix)) return []
    const page = link.href.slice(prefix.length).split('&')[0]
    if (!/^[1-9]\d{0,8}$/.test(page)) return []
    const at = t.text.lastIndexOf(footer.text)
    if (at <= 0) return []
    const quote = t.text.slice(0, at).trim().replace(/^!\[\]\(\/[^\n)]+\.png\)\n+/, '').replace(/\\([\\[\]*_~<>#|$!\x60])/g, '$1')
    const excerpt = excerptRange(quote)
    if (!excerpt) return []
    return [{...pdfPosition(Number(page), link.href.split('#')[1]), text: excerpt.text, quote,
      pdf, path: doc.path, title: doc.title || doc.path, line: span.line}]
  })
  const quoted = new Set(excerpts.map(e => e.line))
  const citations: Backlink[] = []
  tokens.forEach((block,i) => {
    const line = spans[i]?.line
    if (!line || quoted.has(line) || !block.raw.includes('#page=')) return
    marked.walkTokens([block], token => {
      if (token.type !== 'link' && token.type !== 'wiki') return
      const [href,label] = token.type === 'link' ? [token.href,token.text] : token.raw.replace(/^!?\[\[|\]\]$/g,'').split('|')
      const target = pdfLink(doc.path, href, token.type === 'wiki')
      if (!target?.startsWith(pdf + '#page=') || href.includes('wuwei-mark=')) return
      const page = Number(target.slice(target.lastIndexOf('=')+1))
      citations.push({pdf, path:doc.path, title:doc.title || doc.path, line, page, last:page,
        quote:label || tr('第 {0} 页', page), text:'', hint:[], citation:true})
    })
  })
  return {excerpts, citations}
}
export type Backlink = {pdf:string; path:string; title:string; line:number; page:number; last:number;
  quote:string; text:string; hint:number[]; citation?:boolean}

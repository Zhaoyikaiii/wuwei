import type {Document} from './api'
import type {Annotation} from './mygo'
import {blockSpans, lex} from './markdown.ts'
import {frontmatter} from './vault.ts'
import {location} from './annotationModel.ts'
import {tr} from './i18n.ts'

export type Excerpt = {path: string; mark: Annotation; result?: {label: string; text: string}}
export type Destination = {path: string; plain: boolean}
export type Section = {line: number; hash: string}

export const destinationKey = (root: string, group: string) => 'wuwei.excerpt.' + JSON.stringify([root, group])

const excerptURL = (path: string) => path.split('/').map(s => encodeURIComponent(s).replaceAll('(', '%28').replaceAll(')', '%29')).join('/')
export const excerptQuery = (path: string) => '](/' + excerptURL(path) + '#page='

export function formatExcerpt({path, mark, result}: Excerpt, plain: boolean) {
  // Treat selected text as text, even when a PDF contains Markdown syntax.
  const escape = (text: string) => text.replace(/[\\[\]*_~<>#|$!\x60]/g, '\\$&')
  const text = mark.quote.trim().replace(/\r\n?/g, '\n')
  if (plain) return result ? result.text.trim() : text
  const label = escape(path.split('/').at(-1)!.replace(/\.md$/i, ''))
  const url = excerptURL(path)
  let fragment = mark.page ? '#page=' + mark.page : ''
  if (mark.page && mark.lines?.length) {
    const end = mark.lines.at(-5)!
    fragment += '&xy=' + mark.lines.slice(1, 3).map(n => n.toFixed(1)).join(',')
    if (end > mark.page) fragment += '&end=' + end
  }
  const link = '[' + label + ' · ' + location(mark) + '](/' + url + fragment + ')'
  const quote = escape(text).split('\n').map(line => '> ' + line).join('\n') + '\n>\n> — ' + link
  // Keep generated text outside the original block so PDF matching uses only the selection.
  if (!result) return quote
  const body = result.text.trim().split(/\r?\n/).map(line => '> ' + escape(line)).join('\n')
  return quote + '\n\n> **' + result.label + '**\n>\n' + body
}

export function insertExcerpt(doc: Document, excerpt: string, section?: Section) {
  const {content, headings = []} = doc
  const newline = content.includes('\r\n') ? '\r\n' : '\n'
  let at = content.length
  if (section) {
    const index = headings.findIndex(h => h.line === section.line)
    if (index < 0 || section.hash !== doc.content_hash) throw Error(tr('目标笔记已更改，本次未写入，请重新选择位置'))
    const next = headings.slice(index + 1).find(h => h.level <= headings[index].level)
    if (next) at = content.split('\n', next.line - 1).join('\n').length + 1
  }
  const before = content.slice(0, at), after = content.slice(at)
  const gap = !before || before === '\uFEFF' || /\n[ \t]*\r?\n$/.test(before) ? '' : before.endsWith('\n') ? newline : newline + newline
  return before + gap + excerpt.replace(/\r?\n/g, newline) + newline + (after ? newline + after : '')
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
  const hint = coords?.length === 2 && coords.every(Number.isFinite) ? coords : []
  const last = Number(params.get('end'))
  return {page, last: Number.isSafeInteger(last) && last > page && last <= 999999999 ? last : page, hint}
}

// Read the same top-level blocks and line numbers as CanvasReading. Code
// samples and ordinary page links do not create backlinks on PDF text.
export function noteExcerpts(doc: Document, pdf: string) {
  const {body} = frontmatter(doc.content)
  const tokens = lex(body), spans = blockSpans(doc.content, body, tokens)
  const prefix = '/' + excerptURL(pdf) + '#page='
  return tokens.flatMap((t, i) => {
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
    const quote = t.text.slice(0, at).trim().replace(/\\([\\[\]*_~<>#|$!\x60])/g, '$1')
    const excerpt = excerptRange(quote)
    if (!excerpt) return []
    return [{...pdfPosition(Number(page), link.href.split('#')[1]), text: excerpt.text, quote,
      pdf, path: doc.path, title: doc.title || doc.path, line: span.line}]
  })
}
export type Backlink = ReturnType<typeof noteExcerpts>[number]

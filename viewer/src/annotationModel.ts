import type {Annotation, AnnotationSet} from './mygo'
import {tr} from './i18n.ts'

export const colors = ['yellow', 'orange', 'green', 'blue'] as const
export type MarkColor = typeof colors[number]
export const markColor = (m: Annotation) => m.color || (m.note ? 'orange' : 'yellow')
export const location = (m: Annotation) => m.page ? tr('第 {0} 页', m.page) : tr('第 {0} 行', m.line)
export const outdated = (m: Annotation, hash?: string) => !!(m.page && m.source_hash && hash && m.source_hash !== hash)
export function sortMarks(items: Annotation[]) {
  return items.sort((a, b) => (a.page ?? a.line!) - (b.page ?? b.line!) || (a.lines?.[2] ?? a.offset ?? 0) - (b.lines?.[2] ?? b.offset ?? 0))
}

export type MarkRow = {path: string; mark: Annotation; stale: boolean}
export type MarkFilter = 'all' | 'highlight' | 'comment' | 'pending' | 'review'
export function filterMarks(sets: AnnotationSet[], filter: MarkFilter, query: string) {
  const q = query.trim().toLowerCase()
  return sets.flatMap(({path, items, source_hash}) => items.filter(m => {
    if (filter === 'review' && !m.review_at) return false
    if (filter === 'highlight' && !m.quote || filter === 'comment' && !m.note || filter === 'pending' && (!m.note || m.resolved)) return false
    return !q || [path, m.quote, m.note, ...(m.replies ?? []).flatMap(r => [r.question, r.answer])].some(t => t.toLowerCase().includes(q))
  }).map(mark => ({path, mark, stale: outdated(mark, source_hash)})))
}

export function markMarkdown(rows: MarkRow[]) {
  const parts: string[] = []
  let last = ''
  for (const {path, mark, stale} of rows) {
    if (path !== last) { parts.push('## ' + path); last = path }
    const ref = mark.page ? '#page=' + mark.page : ''
    const link = path.split('/').map(encodeURIComponent).join('/')
    const title = '[' + location(mark) + '](/' + link + ref + ')' + (stale ? ' · ' + tr('PDF 版本已变化') : '')
    const quote = mark.quote ? '> ' + mark.quote.replaceAll('\n', '\n> ') : ''
    const note = mark.note ? '- [' + (mark.resolved ? 'x' : ' ') + '] ' + mark.note.replaceAll('\n', '\n  ') : ''
    const replies = (mark.replies ?? []).map(r => '> ' + (r.question + '\n\n' + r.answer).replaceAll('\n', '\n> '))
    parts.push([title, quote, note, ...replies].filter(Boolean).join('\n\n'))
  }
  return parts.join('\n\n') + '\n'
}

// Use surrounding text to disambiguate repeated quotes only when exactly
// one passage matches. Older marks may have no context.
export function findQuote(text: string, {quote, context}: Pick<Annotation, 'quote' | 'context'>) {
  if (!quote) return -1
  const index = text.indexOf(quote)
  if (index < 0 || text.indexOf(quote, index + 1) < 0) return index
  const parts = context?.split(' […] ')
  if (parts?.length !== 2) return -1
  const passage = parts[0] + quote + parts[1]
  const at = text.indexOf(passage)
  return at >= 0 && text.indexOf(passage, at + 1) === -1 ? at + parts[0].length : -1
}

export const colorLabel = (index: number) => localStorage.getItem('wuwei.mark.label.' + colors[index]) ||
  [tr('重要知识'), tr('疑问'), tr('已理解'), tr('待研究')][index]

export function knowledgeBody(path: string, mark: Annotation) {
  const source = '/' + path.split('/').map(encodeURIComponent).join('/')
  const fragment = (mark.page ? 'page=' + mark.page + '&' : '') + 'wuwei-mark=' + encodeURIComponent(mark.id)
  return '[' + tr('回到原文') + '](' + source + '#' + fragment + ') · ' + location(mark) + '\n\n' +
    markMarkdown([{path, mark, stale: false}])
}

export function nextReview(mark: Annotation, known: boolean, now: number) {
  return {...mark, updated_at: now, review_at: now + (known ? 7 * 86400000 : 600000)}
}

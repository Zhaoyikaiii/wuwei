import type {AnnotationSet, PDFRequest, PDFResponse} from './mygo'
import type {CanvasTerminalCard} from './useCanvasTerminals'
import type {Group} from './groupState'
import {location} from './annotationModel.ts'

export type WorkspaceHit = {title: string; detail: string; snippet?: string} & (
  | {kind: 'pdf'; path: string; page?: number}
  | {kind: 'mark'; path: string; id: string}
  | {kind: 'terminal' | 'group'; id: string}
)
export type SearchScope = WorkspaceHit['kind'] | 'all' | 'note'

export function snippet(content: string, query: string) {
  const text = content.replace(/\s+/g, ' ').trim()
  const at = text.toLowerCase().indexOf(query)
  if (at < 0) return
  const start = Math.max(0, at - 42), end = at + query.length + 70
  return (start ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '')
}

export function workspaceMatches(query: string, scope: SearchScope, groups: Pick<Group, 'id'|'name'>[],
  terminals: Pick<CanvasTerminalCard,'id'|'machine'|'title'|'cwd'|'program'>[], paths: string[], sets: AnnotationSet[]) {
  const hits: WorkspaceHit[] = []
  const matches = (s: string) => s.toLowerCase().includes(query)
  if (scope === 'all' || scope === 'group') for (const group of groups) {
    if (matches(group.name)) hits.push({kind:'group', id:group.id, title:group.name, detail:group.id})
  }
  if (scope === 'all' || scope === 'terminal') for (const t of terminals) {
    const detail = [t.machine, t.program, t.cwd].filter(Boolean).join(' · ')
    if (matches(t.title) || matches(detail)) hits.push({kind:'terminal', id:t.id, title:t.title, detail})
  }
  if (scope === 'all' || scope === 'pdf') for (const path of paths) {
    if (matches(path)) hits.push({kind:'pdf', path, title:path.split('/').at(-1)!, detail:path})
  }
  if (scope === 'all' || scope === 'mark') for (const {path, items} of sets) {
    for (const mark of items) {
      if (mark.deleted_at) continue
      const fields = [mark.note, mark.quote, ...(mark.replies ?? []).flatMap(r => [r.question,r.answer])]
      const found = fields.find(t => t && matches(t))
      if (!found && !matches(path)) continue
      hits.push({kind:'mark', path, id:mark.id, title:path.split('/').at(-1)!, detail:path + ' · ' + location(mark),
        snippet:found ? snippet(found, query) : (mark.note || mark.quote).slice(0,120)})
      if (hits.length >= 80) return hits
    }
  }
  return hits
}

type Reader = {active?: () => boolean; pages: number; text: (page: number) => string
  request: (req: PDFRequest, attached: () => boolean) => Promise<PDFResponse>}
const readers = new Map<string, Map<string, Reader>>()
function selectedReader(id: string) {
  const views = readers.get(id)
  if (!views) return
  return [...views.values()].find(reader => reader.active?.()) ?? views.values().next().value
}
const key = (root: string, group: string, path: string) => JSON.stringify([root,group,path])
export function registerPdf(root: string, group: string, path: string, reader: Reader, view = path) {
  const id = key(root,group,path)
  const views = readers.get(id) ?? new Map<string, Reader>()
  readers.set(id, views)
  views.set(view, reader)
  return () => {
    if (views.get(view) !== reader) return
    views.delete(view)
    if (!views.size) readers.delete(id)
  }
}

export function requestWorkspacePdf(req: PDFRequest) {
  const id = key(req.root,req.group,req.path), reader = selectedReader(id)
  if (!reader) throw Error('PDF card is not loaded in this workspace')
  return reader.request(req, () => selectedReader(id) === reader)
}

// One step extracts at most one page. Palette searches stay local.
export function* pdfMatches(root: string, group: string, paths: string[], query: string, perBook: number, onError: (e: unknown) => void) {
  for (const path of paths) {
    const id = key(root,group,path), reader = selectedReader(id)
    if (!reader) continue
    let count = 0
    for (let page = 1; page <= reader.pages && count < perBook; page++) {
      if (reader !== selectedReader(id)) break
      let match: string | undefined
      try { match = snippet(reader.text(page), query) }
      catch (e) { onError(e) }
      if (match) count++
      yield match ? {kind:'pdf' as const, path, page, title:path.split('/').at(-1)!, detail:path, snippet:match} : undefined
    }
  }
}

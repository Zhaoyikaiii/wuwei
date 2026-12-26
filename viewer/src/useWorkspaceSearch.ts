import {useEffect, useMemo, useState} from 'react'
import {useQueries, useQuery} from '@tanstack/react-query'
import type {Board} from './WalkLayer'
import {markQuery} from './Annotations'
import {errorText, pdfIndex} from './api'
import {usePdfIndex} from './usePdfIndex'
import {groupLabel} from './groupState'
import {isPdf, pdfPath} from './pdf'
import {pdfMatches, workspaceMatches, type SearchScope, type WorkspaceHit} from './workspaceSearch'

function markedPaths(root: string) {
  const prefix = 'wuwei.mark.path.'
  const paths = new Set<string>()
  let keys: string[]
  try { keys = Object.keys(localStorage) } catch { return [] }
  for (const key of keys) {
    if (!key.startsWith(prefix)) continue
    try {
      const [vault,path] = JSON.parse(key.slice(prefix.length))
      if (vault === root && typeof path === 'string') paths.add(path)
    } catch { /* Ignore invalid local history keys. */ }
  }
  return [...paths]
}

export function useWorkspaceSearch(board: Board, term: string, scope: SearchScope) {
  const {root, group, groups, items} = board.walk
  const query = term.trim().toLowerCase().replace(/\s+/g, ' ')
  const index = usePdfIndex(root)
  const inPdf = scope === 'pdf' || scope === 'all'
  const [termReady, setTermReady] = useState('')
  useEffect(() => {
    const timer = window.setTimeout(() => setTermReady(query), 200)
    return () => clearTimeout(timer)
  }, [query])
  const enabled = !!query && inPdf && !!root
  const stored = useQuery({
    queryKey:['pdf-search', root, query, index.dataUpdatedAt], retry:false, gcTime:0,
    enabled:enabled && termReady === query,
    refetchInterval:index.isFetching ? 1200 : false,
    queryFn:({signal}) => pdfIndex(root, {action:'search',query}, signal),
  })
  const files = useMemo(() => [...new Set(items.map(i => pdfPath(i.path)).filter(isPdf))], [items])
  const searchMarks = !!query && (scope === 'all' || scope === 'mark')
  const paths = useMemo(() => searchMarks ? markedPaths(root) : [], [root, searchMarks])
  const marks = useQueries({queries: paths.map(path => ({...markQuery(root, path), retry:false}))})
  const live = index.isFetching || !!index.error || !!index.data || !!stored.error
  const metadata = query ? workspaceMatches(query, scope, groups.map(g => ({id:g.id, name:groupLabel(g)})),
    board.terminals?.items ?? [], live ? files : [], marks.flatMap(m => m.data ? [m.data] : [])) : []
  const scan = useMemo(() => live && query && files.length && (scope === 'all' || scope === 'pdf')
    ? {root, group: group.id, files, query, scope} : undefined, [live, root, group.id, files, query, scope])
  const [pdf, setPdf] = useState<{scan: typeof scan; hits: WorkspaceHit[]; pending: boolean; error?: string}>()
  useEffect(() => {
    if (!scan) return
    let error: string | undefined
    const pages = pdfMatches(scan.root, scan.group, scan.files, scan.query, scan.scope === 'all' ? 3 : 50,
      e => { error ??= errorText(e) })
    const hits: WorkspaceHit[] = []
    let frame = 0
    function step() {
      const end = performance.now() + 5
      const before = hits.length
      try {
        do {
          const next = pages.next()
          if (next.value) hits.push(next.value)
          if (next.done || hits.length === 80) {
            setPdf({scan,hits,pending:false,error})
            return
          }
        } while (performance.now() < end)
        if (hits.length !== before) setPdf({scan,hits:[...hits],pending:true})
        frame = requestAnimationFrame(step)
      } catch (e) { setPdf({scan,hits,pending:false,error:errorText(e)}) }
    }
    const timer = window.setTimeout(step, 240)
    return () => { window.clearTimeout(timer); cancelAnimationFrame(frame) }
  }, [scan])
  const current = scan && pdf?.scan === scan ? pdf : undefined
  const hits = [...metadata, ...(current?.hits || [])]
  const known = new Set(hits.flatMap(h => h.kind === 'pdf' ? [JSON.stringify([h.path,h.page])] : []))
  if (enabled) for (const {path,page,snippet} of stored.data?.hits ?? []) {
    if (!known.has(JSON.stringify([path,page]))) hits.push({kind:'pdf', path, page, snippet, title:path.split('/').at(-1)!, detail:path})
  }
  return {
    hits, indexing:index.isFetching, reindex:index.refetch,
    pending: (enabled && (index.isFetching || stored.isPending)) || marks.some(m => m.isPending) || (!!scan && (!current || current.pending)),
    error: current?.error || marks.find(m => m.error)?.error?.message ||
      (enabled && stored.error?.message) || (scope === 'pdf' && (index.error?.message || index.data)),
  }
}

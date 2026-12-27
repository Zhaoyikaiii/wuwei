import {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'
import {skipToken, useQuery, useQueryClient} from '@tanstack/react-query'
import {errorText, readStorage} from './api'
import type {Annotation} from './mygo'
import type {Backlink} from './excerpt'
import {sectionAt, type Heading} from './pdfChapters'
import {tr} from './i18n'
import {Icon} from './Icon'

type Matches = {ranges: Uint32Array; before: string; match: string; after: string}
export interface PdfNavigator {
  outline(): Heading[]
  history(forward: boolean): void
  thumbnail(page: number): ImageData
  section_text(page: number, top: number, bottom: number): string
  jump(page: number, top?: number): void
  find_page(page: number, query: string): Matches | undefined
  show_match(page: number, start: number, end: number): void
}
export type PdfMode = 'outline' | 'search' | 'pages' | 'bookmarks' | 'summary'
type Props = {
  reader: PdfNavigator; page: number; top: number; count: number
  mode: PdfMode; change: (mode?: PdfMode) => void
  marks: Annotation[]; links: Backlink[]; bookmarkKey: string
  flash: (id: string) => void; follow: (link: Backlink) => void
}

function chapters(items: Heading[]) {
  const parents: number[] = []
  return items.map((item, i) => {
    parents.length = item.depth
    const ancestors = parents.slice()
    parents.push(i)
    return {...item, i, ancestors, branch: items[i + 1]?.depth > item.depth}
  })
}

function Contents({reader, page, top, change}: Props) {
  const entries = useMemo(() => chapters(reader.outline()), [reader])
  const [filter, setFilter] = useState('')
  const query = filter.trim().toLowerCase()
  const [expanded, setExpanded] = useState(new Map<number, boolean>())
  const active = sectionAt(entries, page, top)
  const open = (i: number) => expanded.get(i) ?? active?.ancestors.includes(i) ?? false
  const matches = query ? entries.filter(e => e.title.toLowerCase().includes(query)) : []
  const found = new Set(matches.flatMap(e => [...e.ancestors, e.i]))
  const rows = query ? entries.filter(e => found.has(e.i)) : entries.filter(e => e.ancestors.every(open))
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!list.current) return
    if (query) { list.current.scrollTop = 0; return }
    const selected = list.current.querySelector<HTMLElement>('[aria-current=location]')
    selected?.scrollIntoView({block:'nearest'})
  }, [active?.i, query])
  function toggle(i: number) {
    setExpanded(new Map(expanded).set(i, !open(i)))
  }
  function visit(item: typeof entries[number]) {
    if (item.page) {
      if (query) {
        const next = new Map(expanded)
        for (const i of item.ancestors) next.set(i, true)
        setExpanded(next)
      }
      reader.jump(item.page, item.top)
    }
    else if (item.branch && !query) toggle(item.i)
  }
  if (!entries.length) return <div className="pdf-nav-empty">
    <p>{tr('此 PDF 没有内置目录。')}</p>
    <button className="text-button" onClick={() => change('search')}>{tr('搜索正文')}</button>
  </div>
  return <>
    <input type="search" value={filter} placeholder={tr('筛选章节')} aria-label={tr('筛选章节')}
      onChange={e => setFilter(e.target.value)} onKeyDown={e => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing && matches.length) visit(matches[0])
      }} />
    <div className="pdf-nav-list" ref={list}>
      {!rows.length && <p>{tr('没有匹配的章节')}</p>}
      {rows.map(item => <div key={item.i} className="pdf-heading" style={{paddingInlineStart: Math.min(item.depth, 6) * 12}}
        aria-current={active === item ? 'location' : undefined}>
        {item.branch && !query
          ? <button className="icon-button" aria-expanded={open(item.i)} aria-label={item.title} onClick={() => toggle(item.i)}>
            <Icon name={open(item.i) ? 'down' : 'right'} /></button>
          : <i />}
        <button className="pdf-heading-link" title={item.title} disabled={!item.page && (!item.branch || !!query)}
          onClick={() => visit(item)}>
          <span>{item.title}</span><small>{item.page}</small>
        </button>
      </div>)}
    </div>
  </>
}

type Result = Matches & {page: number; offset: number}
function FindText({reader, count}: Props) {
  const [input, setInput] = useState('')
  const query = input.trim()
  const [scan, setScan] = useState<{query: string; results: Result[]; total: number; done: boolean; error?: string}>()
  const [index, setIndex] = useState(-1)
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!query) return
    const results: Result[] = []
    let page = 1, total = 0, frame = 0
    function step() {
      const deadline = performance.now() + 5
      const before = total
      try {
        do {
          const hit = reader.find_page(page, query)
          if (hit) {
            results.push({...hit, page, offset:total})
            total += hit.ranges.length / 2
          }
          page++
        } while (page <= count && performance.now() < deadline)
      } catch (e) {
        setScan({query, results, total, done:true, error:errorText(e)})
        return
      }
      if (total !== before || page > count) setScan({query, results:results.slice(), total, done:page > count})
      if (page <= count) frame = requestAnimationFrame(step)
    }
    const timer = window.setTimeout(step, 220)
    return () => {
      clearTimeout(timer)
      cancelAnimationFrame(frame)
      reader.show_match(0, 0, 0)
    }
  }, [reader, query, count])
  const current = scan?.query === query ? scan : undefined
  const total = current?.total ?? 0
  function select(n: number) {
    if (!total) return
    const next = (n + total) % total
    const hit = current!.results.find(r => next < r.offset + r.ranges.length / 2)!
    const i = (next - hit.offset) * 2
    try {
      reader.show_match(hit.page, hit.ranges[i], hit.ranges[i + 1])
      setIndex(next)
    } catch (e) {
      setScan({...current!, error:errorText(e)})
    }
  }
  useEffect(() => {
    list.current!.querySelector('[aria-current=location]')?.scrollIntoView({block:'nearest'})
  }, [index])
  return <>
    <input type="search" autoFocus value={input} aria-label={tr('搜索正文')} placeholder={tr('搜索正文')}
      onChange={e => { setInput(e.target.value); setIndex(-1) }}
      onKeyDown={e => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) select(e.shiftKey ? Math.max(0, index) - 1 : index + 1)
      }} />
    {query && <div className="pdf-find-steps">
      <span role="status">{current?.done ? (total ? (index + 1) + ' / ' + total : tr('没有找到匹配的结果。')) : tr('正在搜索…') + ' ' + total}</span>
      <button className="icon-button" aria-label={tr('上一个匹配')} disabled={!total} onClick={() => select(Math.max(0, index) - 1)}><Icon name="left" /></button>
      <button className="icon-button" aria-label={tr('下一个匹配')} disabled={!total} onClick={() => select(index + 1)}><Icon name="right" /></button>
    </div>}
    <div className="pdf-nav-list" ref={list}>
      {current?.error && <p role="alert">{current.error}</p>}
      {current?.results.map(hit => <button key={hit.page} className="pdf-page-result"
        aria-current={index >= hit.offset && index < hit.offset + hit.ranges.length / 2 ? 'location' : undefined}
        onClick={() => select(hit.offset)}>
        <small>{tr('第 {0} 页', hit.page)} · {tr('{0} 处匹配', hit.ranges.length / 2)}</small>
        <span>{hit.before}<mark>{hit.match}</mark>{hit.after}</span>
      </button>)}
    </div>
  </>
}

const thumbHeight = 188
function Thumbnails({reader, count, page}: Props) {
  const list = useRef<HTMLDivElement>(null)
  const [range, setRange] = useState([0, 0])
  useLayoutEffect(() => {
    const node = list.current!
    function update() {
      const first = Math.floor(node.scrollTop / thumbHeight)
      const last = Math.min(count, Math.ceil((node.scrollTop + node.clientHeight) / thumbHeight))
      setRange(prev => prev[0] === first && prev[1] === last ? prev : [first, last])
    }
    const resize = new ResizeObserver(update)
    resize.observe(node)
    node.addEventListener('scroll', update)
    update()
    return () => { resize.disconnect(); node.removeEventListener('scroll', update) }
  }, [count])
  useLayoutEffect(() => {
    const node = list.current!
    const y = (page - 1) * thumbHeight
    if (y < node.scrollTop || y + thumbHeight > node.scrollTop + node.clientHeight)
      node.scrollTop = y - (node.clientHeight - thumbHeight) / 2
  }, [page])
  useEffect(() => {
    const pending = Array.from(list.current!.querySelectorAll<HTMLCanvasElement>('canvas:not([data-drawn])'))
    function draw() {
      const canvas = pending.shift()!
      try {
        const image = reader.thumbnail(Number(canvas.dataset.page))
        canvas.width = image.width
        canvas.height = image.height
        canvas.getContext('2d')!.putImageData(image, 0, 0)
        canvas.dataset.drawn = 'true'
      } catch (e) { canvas.title = errorText(e) }
      if (pending.length) frame = requestAnimationFrame(draw)
    }
    let frame = pending.length ? requestAnimationFrame(draw) : 0
    return () => cancelAnimationFrame(frame)
  }, [range, reader])
  return <div className="pdf-nav-list pdf-thumbs" ref={list}>
    <div style={{height:thumbHeight * count, paddingTop:thumbHeight * range[0]}}>
      {Array.from({length:range[1]-range[0]}, (_, i) => {
        const n = range[0] + i + 1
        return <button key={n} style={{height:thumbHeight}} aria-current={n === page ? 'page' : undefined}
          aria-label={tr('第 {0} 页', n)} onClick={() => reader.jump(n)}>
          <canvas data-page={n} /><small>{n}</small>
        </button>
      })}
    </div>
  </div>
}

type Bookmark = {id:string; page:number; top:number; title:string; group:string}
function Bookmarks({reader, page, top, bookmarkKey}: Props) {
  const client = useQueryClient()
  const queryKey = ['pdf-bookmarks', bookmarkKey]
  const {data:items=[]} = useQuery({
    queryKey, queryFn:skipToken, gcTime:0, initialData:() => readStorage<Bookmark[]>(bookmarkKey, []),
  })
  const [draft, setDraft] = useState<Bookmark>()
  const [issue, setIssue] = useState('')
  function save(update: (current: Bookmark[]) => Bookmark[]) {
    try {
      client.setQueryData<Bookmark[]>(queryKey, current => {
        const next = update(current ?? []).sort((a,b) => a.group.localeCompare(b.group) || a.page-b.page || a.top-b.top)
        localStorage.setItem(bookmarkKey, JSON.stringify(next))
        return next
      })
    } catch (e) { setIssue(errorText(e)); return }
    setDraft(undefined)
    setIssue('')
  }
  return <div className="pdf-nav-list">
    {issue && <p role="alert">{issue}</p>}
    {draft ? <form className="pdf-bookmark" onSubmit={e => {
      e.preventDefault()
      if (!draft.title.trim()) return
      const item = {...draft, title:draft.title.trim(), group:draft.group.trim()}
      save(current => draft.id ? current.map(b => b.id === draft.id ? item : b)
        : [...current, {...item, id:crypto.randomUUID?.() ?? crypto.getRandomValues(new Uint32Array(4)).join('-')}])
    }}>
      <input autoFocus aria-label={tr('书签名称')} value={draft.title} onFocus={e => e.target.select()}
        onChange={e => setDraft({...draft, title:e.target.value})} />
      <input aria-label={tr('书签分组')} placeholder={tr('书签分组')} value={draft.group}
        onChange={e => setDraft({...draft, group:e.target.value})} />
      <div><button className="text-button" type="submit" disabled={!draft.title.trim()}>{tr('保存')}</button>
        <button className="text-button" type="button" onClick={() => setDraft(undefined)}>{tr('取消')}</button></div>
    </form> : <button className="text-button pdf-bookmark-add" onClick={() => setDraft({
      id:'', page, top, group:'', title:sectionAt(reader.outline(), page, top)?.title || tr('第 {0} 页', page)
    })}>{tr('添加当前位置')}</button>}
    {items.map((b,i) => <div key={b.id}>
      {items[i-1]?.group !== b.group && <strong className="pdf-group-name">{b.group || tr('未分组')}</strong>}
      <div className="pdf-heading">
        <button className="pdf-heading-link" onClick={() => reader.jump(b.page,b.top)}><span>{b.title}</span><small>{b.page}</small></button>
        <button className="icon-button" aria-label={tr('编辑书签')} onClick={() => setDraft(b)}><Icon name="edit" /></button>
        <button className="icon-button" aria-label={tr('删除书签')} onClick={() => save(current => current.filter(item => item.id !== b.id))}><Icon name="trash" /></button>
      </div>
    </div>)}
  </div>
}

function ChapterSummary({reader, page, top, marks, links, flash, follow}: Props) {
  const entries = useMemo(() => reader.outline(), [reader])
  const active = sectionAt(entries, page, top)
  const groups = useMemo(() => {
    const rows = [
      ...marks.filter(m => !m.deleted_at && m.page).map(mark => ({page:mark.page!, y:mark.lines?.[2], mark, link:undefined})),
      ...links.map(link => ({page:link.page, y:link.hint[1], link, mark:undefined})),
    ].sort((a,b) => a.page - b.page || (a.y ?? 0) - (b.y ?? 0))
    const result = new Map<Heading | undefined, typeof rows>()
    for (const row of rows) {
      // A plain #page link has no vertical coordinate. Prefer the first heading on that page.
      const section = row.y === undefined
        ? entries.find(e => e.page === row.page) ?? sectionAt(entries, row.page, 0)
        : sectionAt(entries, row.page, row.y)
      if (!result.has(section)) result.set(section, [])
      result.get(section)!.push(row)
    }
    return [...result]
  }, [entries, marks, links])
  if (!groups.length) return <p>{tr('还没有高亮、批注或笔记摘录。')}</p>
  return <div className="pdf-nav-list">
    {groups.map(([section, rows]) => <section key={entries.indexOf(section!)} className="pdf-summary">
      {section && <button className="pdf-group-name" aria-current={section === active ? 'location' : undefined}
        onClick={() => reader.jump(section.page!,section.top)}>{section.title}</button>}
      {rows.map(({page:n,y,mark,link},i) => <button className="pdf-page-result" key={mark ? mark.id : link.path + ':' + i}
        title={link?.path} onClick={() => {
          if (mark) { flash(mark.id); reader.jump(n,y) }
          else follow(link)
        }}>
        <small>{tr('第 {0} 页', n)} · {mark ? mark.note ? tr('批注') : tr('高亮') : link.title}</small>
        <span>{mark ? mark.note || mark.quote : link.quote}</span>
        {mark?.note && mark.quote && <span className="pdf-summary-quote">{mark.quote}</span>}
      </button>)}
    </section>)}
  </div>
}

export function PdfExcerpts({links, page, follow, source, close, edit}: {
  links: Backlink[]; page: number; follow: (link: Backlink) => void; source: (link: Backlink) => void
  close: () => void; edit?: () => void
}) {
  const [filter, setFilter] = useState('')
  const [current, setCurrent] = useState(false)
  const query = filter.trim().toLowerCase()
  const results = links.filter(link => (!current || (link.page <= page && page <= link.last)) &&
    (!query || [link.quote, link.title, link.path].some(value => value.toLowerCase().includes(query))))
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => { input.current?.focus({preventScroll:true}) }, [])
  return <aside className="pdf-nav pdf-references" aria-label={tr('关联笔记')} onKeyDown={e => {
    e.stopPropagation()
    if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.preventDefault(); close() }
  }}>
    <header>
      <button aria-pressed={!current} onClick={() => setCurrent(false)}>{tr('全部')}</button>
      <button aria-pressed={current} onClick={() => setCurrent(true)}>{tr('仅本页')}</button>
      <small>{tr('摘录 {0}', results.length)}</small>
      <button className="icon-button" aria-label={tr('关闭')} onClick={close}><Icon name="close" /></button>
    </header>
    <input type="search" ref={input} aria-label={tr('搜索摘录或笔记')} placeholder={tr('搜索摘录或笔记')}
      value={filter} onChange={e => setFilter(e.target.value)} onKeyDown={e => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing && results.length) follow(results[0])
      }} />
    <div className="pdf-nav-list">
      {edit && <button className="pdf-page-result" onClick={edit}>{tr('编辑标注')}</button>}
      {!results.length && <p>{tr('没有找到匹配的结果。')}</p>}
      {results.map(link => {
        const label = link.page === link.last ? tr('第 {0} 页',link.page) : tr('第 {0}–{1} 页',link.page,link.last)
        const at = link.quote.toLowerCase().indexOf(query)
        return <div className="pdf-reference-row" key={link.path + ':' + link.line}>
          <button className="pdf-page-result" title={link.path} onClick={() => follow(link)}>
            <small>{label} · {link.title}</small>
            <span>{query && at >= 0 ? <>{at > 28 && '…'}{link.quote.slice(Math.max(0,at-28),at)}<mark>{link.quote.slice(at,at+query.length)}</mark>{link.quote.slice(at+query.length,at+query.length+100)}</> : link.quote.slice(0,128)}</span>
          </button>
          <button className="icon-button" aria-label={tr('回到原文')} title={tr('回到原文') + ' · ' + label}
            onClick={() => source(link)}><Icon name="focus" /></button>
        </div>
      })}
    </div>
  </aside>
}

export function PdfNavigation(props: Props) {
  const {mode, change} = props
  return <aside className="pdf-nav" aria-label={tr('PDF 导航')} onKeyDown={e => {
    e.stopPropagation()
    if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.preventDefault(); change() }
  }}>
    <header>
      <button aria-label={tr('章节目录')} aria-pressed={mode === 'outline'} onClick={() => change('outline')}>{tr('章节')}</button>
      <button aria-pressed={mode === 'pages'} onClick={() => change('pages')}>{tr('缩略图')}</button>
      <button aria-pressed={mode === 'bookmarks'} onClick={() => change('bookmarks')}>{tr('书签')}</button>
      <button aria-label={tr('章节汇总')} aria-pressed={mode === 'summary'} onClick={() => change('summary')}>{tr('汇总')}</button>
      <button aria-label={tr('正文搜索')} aria-pressed={mode === 'search'} onClick={() => change('search')}><Icon name="search" /></button>
      <button className="icon-button" aria-label={tr('关闭')} onClick={() => change()}><Icon name="close" /></button>
    </header>
    {mode === 'outline' && <Contents {...props} />}
    {mode === 'pages' && <Thumbnails {...props} />}
    {mode === 'bookmarks' && <Bookmarks {...props} />}
    {mode === 'summary' && <ChapterSummary {...props} />}
    {mode === 'search' && <FindText {...props} />}
  </aside>
}

import {useEffect, useEffectEvent, useRef, useState} from 'react'
import {flushSync} from 'react-dom'
import {useQuery, useQueryClient} from '@tanstack/react-query'
import type {QueryResult} from './mygo'
import {excerptURL, referenceQueries, pdfReferences, type Backlink} from './excerpt'
import {errorText, native, pdfBytes, pdfIndex, post, readStorage} from './api'
import {useDesk} from './desk'
import {tr} from './i18n'
import {Icon} from './Icon'
import {packPdfMarks} from './pdfMarks'
import {registerPdf} from './workspaceSearch'
import {pdfRequest} from './pdfChapters'
import {PdfTranslation} from './PdfTranslation'
import {PdfExcerpts, PdfNavigation, type PdfMode, type PdfNavigator} from './PdfNavigation'
import {InlineMarkTools, MarkButtons, MarkPanel, useAnnotations} from './Annotations'
import {PdfRecognition, usePdfLayers, type Scan} from './PdfRecognition'
import {pngCrop} from './pdfImage'
import {loadPdfRuntime, pdfAssets} from './pdfRuntime'

const actions = ['highlight', 'note', 'terminal', 'append', 'choose', 'translate'] as const
const autoAppend = actions.length
interface PdfPosition {page: number; zoom?: number; left: number; top: number}
interface Reader extends PdfNavigator {
  set_appearance(dark: boolean): void
  page_box(page:number): Float32Array
  set_ocr(page:number, texts:string[], boxes:Float32Array): void
  crop(page: number, rect: Float32Array): ImageData
  page_text(page: number): string
  area(x: number, y: number, endX: number, endY: number): void
  preview_excerpt(page: number, last: number, text: string, start: number, end: number, hint: Float32Array): void
  search_quote(text: string): void
  next_match(): void
  zoom(direction: -1 | 0 | 1): void
  capture(action: number): void
  clear_selection(): void
  set_links(texts: string[], positions: Float32Array): void
  set_marks(data: Float32Array): void
}
interface ReaderWindow extends Window {
  openPdf(data: Uint8Array, page: number, report: (page: number, count: number, zoom: number, selected: boolean, first: number, last: number,
    fitWidth: boolean, left: number, top: number, back: boolean, forward: boolean) => void,
    selection: (text: string, lines: Float32Array, action: number, context: string, error: string) => void, edit: (index: number) => void,
    area: (rect: Float32Array, text: string) => void, excerpt: (found: boolean) => void,
    links: (indices: Uint32Array, mark?: number) => void, position: Partial<PdfPosition>, runtime: typeof loadPdfRuntime): Promise<Reader>
}
interface Props {groupId: string; viewKey?: string; duplicate?: (page: number) => void; path: string; page?: number; onPage: (path: string, page: number) => void; active: boolean; onActivate: () => void}

export function PdfCard(props: Props) {
  const {root} = useDesk()
  const positionKey = 'wuwei.pdf.view.' + JSON.stringify([root, props.groupId, props.viewKey ?? props.path])
  return <PdfReader key={positionKey} {...props} root={root} positionKey={positionKey} />
}

type References = ReturnType<typeof pdfReferences>
type Backlinks = {excerpts: Backlink[]; all: Backlink[]; byNote: Map<string, References>}

async function readBacklinks(root: string, path: string, signal: AbortSignal, previous?: Backlinks, changed?: ReadonlySet<string>): Promise<Backlinks> {
  const results = await Promise.all(referenceQueries(path).map(q => post<QueryResult>('query', {mode:'grep', q, limit:100}, signal)))
  const notes = new Set(results.flatMap(result => (result.items ?? []).map(item => item.path).filter(p => /\.md$/i.test(p))))
  // Recheck membership on every revision. Only reuse parsed Markdown when
  // the change list covers exactly the revision after the cached one.
  const byNote = new Map<string, References>(), missing: string[] = []
  for (const name of notes) {
    const cached = changed && !changed.has(name) && previous?.byNote.get(name)
    if (cached) byNote.set(name, cached)
    else missing.push(name)
  }
  for (let start = 0; start < missing.length;) {
    const paths = missing.slice(start, start + 32)
    const batch = await pdfIndex(root, {action:'references', paths}, signal)
    let until = performance.now() + 5
    for (const note of batch.notes ?? []) {
      if (performance.now() >= until) {
        await new Promise(resolve => setTimeout(resolve, 0))
        until = performance.now() + 5
      }
      signal.throwIfAborted()
      byNote.set(note.path, pdfReferences(note, path))
    }
    start += batch.next || paths.length
  }
  const refs = [...notes].flatMap(name => byNote.get(name) ?? [])
  const excerpts = refs.flatMap(r => r.excerpts).sort((a, b) => a.page - b.page || a.path.localeCompare(b.path) || a.line - b.line)
  return {byNote, excerpts, all:[...excerpts, ...refs.flatMap(r => r.citations)]}
}

function PdfReader({positionKey, groupId, path, viewKey = path, duplicate, page: requested, onPage, root, active, onActivate}: Props & {root: string; positionKey: string}) {
  const isActive = useRef(active)
  isActive.current = active
  const [saved] = useState(() => readStorage<PdfPosition | null>(positionKey, null))
  const page = requested ?? (saved && Number.isSafeInteger(saved.page) && saved.page > 0 ? saved.page : 1)
  const [translating, setTranslating] = useState(false)
  const [navigation, setNavigation] = useState<PdfMode | 'tools'>()
  const [choices, setChoices] = useState<'all' | {links: Backlink[]; mark?: number}>()
  const [areaMode, setAreaMode] = useState<boolean | 'ocr'>(false)
  const [version,setVersion] = useState('')
  const [scan,setScan] = useState<Scan>()
  const [box, setBox] = useState<number[]>()
  const directoryOpen = !!navigation && navigation !== 'search' && navigation !== 'tools'
  const card = useRef<HTMLDivElement>(null)
  const offset = useRef(0)
  const [sectionTop, setSectionTop] = useState(0)
  const showSection = useEffectEvent(() => {
    if (navigation === 'outline' || navigation === 'bookmarks' || navigation === 'summary') setSectionTop(offset.current)
  })
  function navigate(mode?: PdfMode | 'tools') {
    onActivate()
    setChoices(undefined)
    setSectionTop(offset.current)
    setNavigation(mode)
    if (mode) { setAreaMode(false); setBox(undefined) }
  }
  const [frame, setFrame] = useState<ReaderWindow>()
  const [frameLoad] = useState(() => {
    let loaded!: (host: ReaderWindow) => void
    const ready = new Promise<ReaderWindow>(resolve => { loaded = resolve })
    return {ready, loaded}
  })
  const [loading, setLoading] = useState<number | 'reader' | 'opening'>()
  const more = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (navigation !== 'tools') return
    const ctl = new AbortController()
    const dismiss = (e:Event) => {
      if (e.target instanceof Element && (more.current?.contains(e.target) ||
          card.current?.querySelector('.pdf-actions')?.contains(e.target))) return
      setNavigation(undefined)
    }
    for (const host of [window,frame]) host?.addEventListener('pointerdown',dismiss,{capture:true,signal:ctl.signal})
    return () => ctl.abort()
  }, [navigation,frame])
  const [view, setView] = useState({page, count: 0, zoom: 0, selected: false, back:false, forward:false})
  const [range, setRange] = useState({page, first: page, last: page})
  const [error, setError] = useState('')
  const [reader, setReader] = useState<Reader>()
  const layers = usePdfLayers(root,path,version,view.count,reader)
  const state = useAnnotations(path, () => reader?.clear_selection())
  const {marks, excerpts} = state
  const receiver = excerpts?.receiver
  const readerKey = useEffectEvent((e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing || e.altKey || e.shiftKey) return
    const dismiss = e.key === 'Escape' && (navigation || areaMode || choices || receiver)
    if (!dismiss && (!(e.ctrlKey || e.metaKey) || e.code !== 'KeyF')) return
    if (e.currentTarget === window && (!active || document.querySelector('dialog[open]') ||
      (e.target instanceof Element && !card.current?.contains(e.target) && e.target.closest('input,textarea,[contenteditable],.herdr-screen')))) return
    if (dismiss && e.currentTarget === window && (!(e.target instanceof Element) ||
      !card.current?.contains(e.target) || !e.target.closest('.pdf-controls,.pdf-area,.pdf-actions'))) return
    e.preventDefault()
    e.stopPropagation()
    if (dismiss) {
      if (!navigation && !areaMode && !choices) excerpts?.receive()
      setChoices(undefined)
      setNavigation(undefined)
      setAreaMode(false)
      setBox(undefined)
      return
    }
    navigate('search')
    card.current?.querySelector<HTMLInputElement>('.pdf-nav input')?.select()
  })
  useEffect(() => {
    if (!reader || !frame) return
    const ctl = new AbortController()
    for (const host of [frame, window]) host.addEventListener('keydown', readerKey, {capture:true, signal:ctl.signal})
    return () => ctl.abort()
  }, [reader, frame])
  useEffect(() => {
    if (!reader || !view.count) return
    let timer: number | undefined
    const unregister = registerPdf(root, groupId, path, {active:() => isActive.current, pages: view.count, text: n => reader.page_text(n),
      request: async (req, attached) => {
        const result = await pdfRequest(req, reader, view.count, {page:shown.current!, top:offset.current}, attached)
        if (req.query && attached()) {
          clearTimeout(timer)
          timer = window.setTimeout(() => reader.show_match(0, 0, 0), 4500)
        }
        return result
      }}, viewKey)
    return () => { clearTimeout(timer); unregister() }
  }, [reader, view.count, root, groupId, path, viewKey])
  const current = useRef({page, onPage})
  current.current = {page, onPage}
  const shown = useRef(requested)
  const source = excerpts?.source?.path === viewKey ? excerpts.source : undefined
  const {revision, changedPaths, newNote} = useDesk()
  const client = useQueryClient()
  const backlinks = useQuery({
    queryKey: ['pdf-backlinks', root, path, revision],
    enabled: !!reader,
    queryFn: ({signal}) => readBacklinks(root, path, signal,
      client.getQueryData<Backlinks>(['pdf-backlinks', root, path, revision - 1]), changedPaths),
    retry: false, staleTime: Infinity, gcTime: 30000,
    placeholderData: previous => previous,
  })
  const chosenMark = choices && choices !== 'all' && choices.mark !== undefined ? marks[choices.mark] : undefined
  function showExcerpts(next: typeof choices) {
    navigate()
    setAreaMode(false)
    setBox(undefined)
    setChoices(next)
  }
  const follow = (link: Backlink) => { setChoices(undefined); excerpts?.follow(link) }
  const hit = useEffectEvent((indices: Uint32Array, mark?: number) => {
    const links = Array.from(indices, i => backlinks.data?.excerpts[i]).filter((l): l is Backlink => !!l)
    if (links.length === 1 && mark === undefined) follow(links[0])
    else if (links.length) showExcerpts({links, mark})
  })
  useEffect(() => { setChoices(prev => prev === 'all' ? prev : undefined) }, [backlinks.data, marks])
  const linked = useRef<Reader | undefined>(undefined)
  useEffect(() => {
    if (!reader) return
    const texts: string[] = [], positions: number[] = []
    backlinks.data?.excerpts.forEach((link, i) => {
      if (link.page > range.last || link.last < range.first) return
      texts.push(link.text)
      positions.push(i, link.page, link.last, link.hint[0] ?? NaN, link.hint[1] ?? NaN, link.hint[2] ?? NaN, link.hint[3] ?? NaN)
    })
    if (!texts.length && linked.current !== reader) return
    reader.set_links(texts, new Float32Array(positions))
    linked.current = texts.length ? reader : undefined
  }, [reader, backlinks.data?.excerpts, range.first, range.last])
  const [missed, setMissed] = useState(false)
  // A drag can also pan the page. Only consume a fresh text selection on release.
  const automatic = !!receiver && !state.binding && !state.disabled && !excerpts?.busy
  useEffect(() => {
    if (!automatic || !frame || !reader) return
    const ctl = new AbortController()
    const options = {capture:true, signal:ctl.signal}
    let start: PointerEvent | undefined, task = 0
    frame.addEventListener('pointerdown', e => {
      cancelAnimationFrame(task)
      start = e.button === 0 && e.isPrimary && !e.altKey && !e.ctrlKey && !e.metaKey ? e : undefined
    }, options)
    frame.addEventListener('pointercancel', () => { start = undefined }, options)
    frame.addEventListener('pointerup', e => {
      const down = start
      start = undefined
      if (!down || e.pointerId !== down.pointerId || Math.hypot(e.clientX-down.clientX,e.clientY-down.clientY) < 3) return
      task = requestAnimationFrame(() => reader.capture(autoAppend))
    }, options)
    return () => { ctl.abort(); cancelAnimationFrame(task) }
  }, [automatic, frame, reader, receiver?.session])
  const capture = useEffectEvent((quote: string, lines: Float32Array, action: number, context: string, message: string) => {
    if (action === autoAppend && (!automatic || (!message && !quote))) return
    if (message || !quote || !lines.length) state.setIssue(message || tr('请选择可提取的 PDF 文字'))
    else state.begin({quote, page: lines[0], lines: Array.from(lines), context}, action === autoAppend ? 'append' : actions[action])
  })
  const edit = useEffectEvent((index: number) => state.edit(marks[index]))
  const activate = useEffectEvent(onActivate)
  const region = useEffectEvent((rect: Float32Array, text: string) => {
    if (!rect.length) { state.setIssue(tr('请在同一页内框选')); return }
    setAreaMode(false)
    try {
      if (areaMode === 'ocr') {
        setScan({page:rect[0],image:pngCrop(reader!,rect[0],rect.slice(1)),rect:Array.from(rect.slice(1)),whole:false,empty:false})
        return
      }
      const image = state.binding ? undefined : pngCrop(reader!, rect[0], rect.slice(1))
      state.begin({quote:text.trim() || tr('框选区域'), area:true, page:rect[0], lines:Array.from(rect)}, 'append', image)
    } catch (e) { state.setIssue(errorText(e)) }
  })

  useEffect(() => {
    const ctl = new AbortController()
    const {signal} = ctl
    let pending: PdfPosition | undefined, timer: number | undefined
    function savePosition() {
      clearTimeout(timer)
      timer = undefined
      if (!pending) return
      try { localStorage.setItem(positionKey, JSON.stringify(pending)) } catch {}
      pending = undefined
    }
    // Keep the toolbar live during trackpad momentum, but only resolve
    // citations and publish the final page to the rest of the workspace.
    let scrolling: number | undefined, visible: typeof range | undefined
    let published = shown.current
    function publish() {
      if (scrolling !== undefined && !signal.aborted) showSection()
      clearTimeout(scrolling)
      scrolling = undefined
      if (!visible) return
      if (!signal.aborted) setRange(visible)
      if (published !== visible.page) {
        published = visible.page
        current.current.onPage(path, published)
      }
      visible = undefined
    }
    function flush() { publish(); savePosition() }
    function bindFrame(host: ReaderWindow) {
      if (signal.aborted) return
      if (!host.openPdf) throw Error(tr('无法加载 Darkline 阅读器'))
      setFrame(host)
      host.addEventListener('wheel', () => {
        clearTimeout(scrolling)
        scrolling = window.setTimeout(publish, 120)
      }, {capture:true, passive:true, signal})
      for (const target of [host, window]) {
        target.addEventListener('pointerdown', publish, {capture:true, signal})
        target.addEventListener('keydown', publish, {capture:true, signal})
      }
      // Apply a pending page before useWalk persists the workspace on exit.
      window.addEventListener('pagehide', () => flushSync(flush), {capture:true, signal})
      window.addEventListener('wuwei:flush-reading', flush, {signal})
      // Mounting a background reader must not activate its card.
      host.addEventListener('pointerdown', activate, {capture: true, signal})
      host.addEventListener('keydown', activate, {capture: true, signal})
      return host
    }
    async function load() {
      const runtime = loadPdfRuntime()
      const file = pdfBytes(root, path, signal, setVersion, (loaded, total) => {
        if (total > 0 && !signal.aborted) setLoading(Math.floor(loaded * 100 / total))
      }).then(bytes => {
        if (!signal.aborted) setLoading('reader')
        return bytes
      })
      const [bytes, host] = await Promise.all([file, frameLoad.ready.then(bindFrame), runtime])
      if (!host || signal.aborted) return
      setLoading('opening')
      const initial = current.current.page
      // An explicit page link wins over the old offset, but keeps the preferred zoom.
      let position: Partial<PdfPosition> = {}
      if (saved?.zoom && Number.isFinite(saved.zoom) && saved.zoom > 0) position.zoom = saved.zoom
      if (saved?.page === initial && Number.isFinite(saved.left) && Number.isFinite(saved.top)) {
        position.left = saved.left
        position.top = saved.top
      }
      let toolbar: typeof view | undefined, previous: typeof range | undefined
      const handle = await host.openPdf(bytes, initial, (n, count, scale, selected, first, last, fitWidth, left, top, back, forward) => {
        if (signal.aborted || !host.innerWidth || !host.innerHeight) return
        const next = {page: n, zoom: fitWidth ? undefined : scale, left, top}
        // Darkline leaves 24 viewport pixels above a destination.
        const section = Math.ceil(top + 24 / scale)
        if (offset.current !== section) {
          offset.current = section
          if (scrolling === undefined) showSection()
        }
        if (next.page !== position.page || next.zoom !== position.zoom || left !== position.left || top !== position.top) {
          position = pending = next
          timer ??= window.setTimeout(savePosition, 350)
        }
        const zoom = Math.round(scale * 100)
        if (!toolbar || toolbar.page !== n || toolbar.count !== count || toolbar.zoom !== zoom ||
            toolbar.selected !== selected || toolbar.back !== back || toolbar.forward !== forward) {
          toolbar = {page:n, count, zoom, selected, back, forward}
          setView(toolbar)
        }
        if (!previous || previous.page !== n || previous.first !== first || previous.last !== last) {
          shown.current = n
          visible = previous = {page:n, first, last}
          if (scrolling === undefined) publish()
        }
      }, (quote, lines, action, context, message) => {
        if (!signal.aborted) capture(quote, lines, action, context, message)
      }, index => { if (!signal.aborted) edit(index) }, (...args) => { if (!signal.aborted) region(...args) },
      found => { if (!signal.aborted) setMissed(!found) },
      (indices, mark) => { if (!signal.aborted) hit(indices, mark) }, position, () => runtime)
      if (signal.aborted) return
      setReader(handle)
      if (current.current.page !== initial) handle.jump(current.current.page)
    }
    load().catch(e => {
      if (signal.aborted) return
      ctl.abort()
      setError(errorText(e))
    })
    return () => { ctl.abort(); flush(); setReader(undefined) }
  }, [frameLoad, root, path, positionKey, saved])

  useEffect(() => {
    if (!reader) return
    // Darkline paints the space between pages inside its own canvas.
    const root = document.documentElement
    const sync = () => reader.set_appearance(getComputedStyle(root).colorScheme === 'dark')
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(root, {attributes: true, attributeFilter: ['class', 'data-theme']})
    return () => observer.disconnect()
  }, [reader])

  useEffect(() => {
    reader?.set_marks(packPdfMarks(marks, state.flash, state.sourceHash))
  }, [marks, reader, state.flash, state.sourceHash])

  useEffect(() => {
    if (page !== shown.current) reader?.jump(page)
  }, [page, reader])

  const clearPreview = useEffectEvent(() => excerpts?.preview())
  useEffect(() => {
    if (!reader || !source) return
    const {page, last, text, start, end, hint, selection} = source
    reader.preview_excerpt(page, last, text, start, end, new Float32Array(hint))
    const timer = selection ? undefined : window.setTimeout(() => clearPreview(), 4500)
    return () => {
      clearTimeout(timer)
      reader.preview_excerpt(0, 0, '', 0, 0, new Float32Array())
      setMissed(false)
    }
  }, [reader, source])

  useEffect(() => {
    if (!state.binding) reader?.search_quote('')
  }, [state.binding, reader])

  useEffect(() => {
    if (view.count && active) localStorage.setItem('wuwei.page.' + JSON.stringify([root, path]), JSON.stringify([range.page, view.count]))
  }, [root, path, active, range.page, view.count])
  const [minutes, setMinutes] = useState(0)
  useEffect(() => {
    if (!active || !view.count) return
    const key = 'wuwei.reading.' + JSON.stringify([root, path])
    let last = performance.now()
    function tick() {
      const now = performance.now()
      const ms = Number(localStorage.getItem(key)) + (document.visibilityState === 'visible' && document.hasFocus() ? Math.min(15000, now - last) : 0)
      last = now
      localStorage.setItem(key, String(ms))
      setMinutes(Math.floor(ms / 60000))
    }
    tick()
    const timer = window.setInterval(tick, 10000)
    return () => { clearInterval(timer); tick() }
  }, [root, path, active, view.count])

  function jump(n: number) {
    if (Number.isInteger(n) && n >= 1 && n <= view.count) reader?.jump(n)
  }
  return (
    <div className="pdf-card" ref={card}>
      {view.count > 0 && <div className="pdf-controls">
        {receiver && <button className="pdf-receiving" aria-label={tr('停止连续摘录')}
          title={tr('第 {0} 行后 · 点击停止连续摘录',receiver.point.line) + ' (Esc)'}
          onClick={() => excerpts.receive()}>
          <span>{receiver.path.split('/').at(-1)!.replace(/\.md$/i,'')}</span><Icon name="close" /></button>}
        <button className="icon-button" disabled={!reader} aria-expanded={directoryOpen}
          title={tr('章节目录')} aria-label={tr('PDF 目录')}
          onClick={() => navigate(directoryOpen ? undefined : 'outline')}><Icon name="list" /></button>
        <button className="icon-button" disabled={!reader} aria-expanded={navigation === 'search'} aria-label={tr('搜索正文')}
          title={tr('搜索正文') + (navigator.platform.startsWith('Mac') ? ' (⌘F)' : ' (Ctrl+F)')}
          onClick={() => navigate(navigation === 'search' ? undefined : 'search')}><Icon name="search" /></button>
        <button className="icon-button pdf-history" title={tr('后退')} aria-label={tr('PDF 后退')} disabled={!view.back} onClick={() => reader?.history(false)}><Icon name="undo" /></button>
        <button className="icon-button pdf-history" title={tr('前进')} aria-label={tr('PDF 前进')} disabled={!view.forward} onClick={() => reader?.history(true)}><Icon name="redo" /></button>
        <button className="icon-button" title={tr('上一页')} aria-label={tr('上一页')} disabled={view.page <= 1} onClick={() => jump(view.page - 1)}><Icon name="left" /></button>
        <input key={view.page} aria-label={tr('PDF 页码')} inputMode="numeric" defaultValue={view.page}
          onFocus={e => e.currentTarget.select()}
          onKeyDown={e => {
            e.stopPropagation()
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') { e.currentTarget.value = String(view.page); e.currentTarget.blur() }
          }}
          onBlur={e => { jump(Number(e.currentTarget.value)); e.currentTarget.value = String(view.page) }} />
        <span title={tr('累计阅读 {0} 分钟', minutes)}> / {view.count}<span className="pdf-percent"> · {Math.round(view.page * 100 / view.count)}%</span></span>
        <button className="icon-button" title={tr('下一页')} aria-label={tr('下一页')} disabled={view.page >= view.count} onClick={() => jump(view.page + 1)}><Icon name="right" /></button>
        <button className="icon-button" title={tr('缩小')} aria-label={tr('缩小')} onClick={() => reader?.zoom(-1)}><Icon name="minus" /></button>
        <button className="pdf-fit" title={tr('适应宽度')} aria-label={tr('适应宽度')} onClick={() => reader?.zoom(0)}>{view.zoom}%</button>
        <button className="icon-button" title={tr('放大')} aria-label={tr('放大')} onClick={() => reader?.zoom(1)}><Icon name="plus" /></button>
        <button className="icon-button" aria-pressed={!!areaMode} disabled={state.disabled || !excerpts || excerpts.busy}
          aria-label={tr('框选')} title={areaMode ? tr('取消框选') : state.binding ? tr('绑定到这里') : tr('框选后追加到笔记')}
          onClick={() => { navigate(); setAreaMode(!areaMode); setBox(undefined) }}><Icon name="selectArea" /></button>
        <button ref={more} className="icon-button" aria-label={tr('更多 PDF 操作')} title={tr('更多 PDF 操作')}
          disabled={!reader} aria-expanded={navigation === 'tools'}
          onClick={() => navigate(navigation === 'tools' ? undefined : 'tools')}><Icon name="more" /></button>
        {state.binding && <button className="text-button" onClick={() => reader?.next_match()}>{tr('下一处')}</button>}
        {!!backlinks.data?.excerpts.length && <button className="icon-button" aria-expanded={!!choices}
          aria-label={tr('摘录 {0}', backlinks.data.excerpts.length)}
          title={tr('摘录 {0}', backlinks.data.excerpts.length) + ' · ' + tr('查看引用此 PDF 的笔记')}
          onClick={() => showExcerpts(choices ? undefined : 'all')}>
          <Icon name="quote" /></button>}
        <InlineMarkTools active={active}/>
        <MarkButtons state={state} active={active} selected={view.selected && !areaMode && !scan} pdf frame={frame} capture={action => {
          if (action === 'translate') {
            navigate()
            setTranslating(false)
          }
          if (view.selected) reader?.capture(actions.indexOf(action))
          else state.begin({quote: '', page: view.page}, 'note')
        }} />
      </div>}
      <MarkPanel state={state} active={active} ready={!!reader} pdf position={m => (m.page! - 1) / Math.max(1, view.count - 1)}
        visible={m => m.page === view.page} search={text => reader?.search_quote(text)} jump={m => reader?.jump(m.page!, m.lines?.[2])} />
      {backlinks.error && <div className="mark-issue">{tr('读取关联笔记失败 · {0}', errorText(backlinks.error))}</div>}
      {missed && <div className="pdf-excerpt-miss" role="status">{tr('无法唯一定位摘录原文')}</div>}
      {!view.count && <div className="pdf-status" role={error ? 'alert' : 'status'}>
        {error ? tr('无法打开 PDF · {0}', error) : loading === 'opening' ? tr('正在打开 PDF…')
          : loading === 'reader' ? tr('正在加载阅读器…')
          : loading === undefined ? tr('正在读取 PDF…') : tr('正在读取 PDF · {0}%', loading)}
      </div>}
      <div className="pdf-spread">
      <div className="pdf-primary">
      {choices && <PdfExcerpts links={choices === 'all' ? backlinks.data?.excerpts ?? [] : choices.links}
        page={view.page} follow={follow} close={() => setChoices(undefined)}
        edit={chosenMark && (() => { state.edit(chosenMark); setChoices(undefined) })}
        source={link => {
          setChoices(undefined)
          excerpts?.preview({...link, path:viewKey, start:0, end:Array.from(link.text).length, selection:false})
        }} />}
      {scan && <PdfRecognition root={root} path={path} scan={scan} layers={layers} close={() => setScan(undefined)} />}
      {navigation === 'tools' && reader && <aside className="pdf-nav pdf-actions" aria-label={tr('更多 PDF 操作')}>
        <button className="pdf-history-compact" disabled={!view.back} onClick={() => { navigate(); reader.history(false) }}>{tr('PDF 后退')}</button>
        <button className="pdf-history-compact" disabled={!view.forward} onClick={() => { navigate(); reader.history(true) }}>{tr('PDF 前进')}</button>
        {duplicate && <button onClick={() => { navigate(); duplicate(view.page) }}>{tr('在新卡片中对照阅读')}</button>}
        <button onClick={() => {
          navigate()
          newNote(path.split('/').at(-1)!.replace(/\.pdf$/i,'.md'), {from:viewKey}, {
            title:tr('新建 PDF 阅读笔记'), body:'[PDF · ' + tr('第 {0} 页',view.page) + '](/' + excerptURL(path) + '#page=' + view.page + ')\n\n',
          })
        }}>{tr('新建 PDF 阅读笔记')}</button>
        {native && <>
          <button onClick={() => { navigate(); state.setSelection(undefined); setTranslating(!translating) }}>
            {translating ? tr('关闭翻译') : tr('整页翻译')}</button>
          <button onClick={() => {
            navigate()
            setTranslating(false)
            try {
              setScan({page:view.page,image:pngCrop(reader,view.page),rect:Array.from(reader.page_box(view.page)),
                whole:true,empty:!reader.page_text(view.page).trim()})
            } catch (e) { state.setIssue(errorText(e)) }
          }}>{tr('识别当前页文字')}</button>
          <button disabled={!!state.binding} onClick={() => { navigate(); setAreaMode('ocr') }}>{tr('框选识别文字或公式')}</button>
        </>}
      </aside>}
      {areaMode === 'ocr' && <div className="pdf-excerpt-miss" role="status">{tr('拖动框选文字或公式 · Esc 取消')}</div>}
      {navigation && navigation !== 'tools' && reader && <PdfNavigation reader={reader} page={view.page} top={sectionTop} count={view.count}
        bookmarkKey={'wuwei.pdf.bookmarks.' + JSON.stringify([root,path])} marks={marks} links={backlinks.data?.all ?? []}
        follow={follow} flash={state.setFlash}
        mode={navigation} change={navigate} />}
      <div className="pdf-window">
      <iframe title={'Darkline · ' + path} src={pdfAssets + 'frame.html'}
        onLoad={e => frameLoad.loaded(e.currentTarget.contentWindow as ReaderWindow)} />
      {areaMode && <div className="pdf-area" onPointerDown={e => {
        if (e.button !== 0) return
        onActivate()
        e.currentTarget.setPointerCapture(e.pointerId)
        setBox([e.nativeEvent.offsetX, e.nativeEvent.offsetY, e.nativeEvent.offsetX, e.nativeEvent.offsetY])
      }} onPointerMove={e => {
        if (box) setBox([box[0], box[1], e.nativeEvent.offsetX, e.nativeEvent.offsetY])
      }} onPointerCancel={() => setBox(undefined)} onPointerUp={e => {
        if (box) reader?.area(box[0], box[1], e.nativeEvent.offsetX, e.nativeEvent.offsetY)
        setBox(undefined)
      }}>
        {box && <div style={{left: Math.min(box[0], box[2]), top: Math.min(box[1], box[3]),
          width: Math.abs(box[0] - box[2]), height: Math.abs(box[1] - box[3])}} />}
      </div>}
      </div>
      </div>
      {translating && reader && <PdfTranslation root={root} reader={reader} page={view.page} active={active}
        close={() => setTranslating(false)} />}
      </div>
    </div>
  )
}

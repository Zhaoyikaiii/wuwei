import {useEffect, useEffectEvent, useRef, useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import type {QueryResult} from './mygo'
import {referenceQueries, pdfReferences, type Backlink} from './excerpt'
import {errorText, native, pdfBytes, post, readStorage} from './api'
import {readNote, useDesk} from './desk'
import {tr} from './i18n'
import {Icon} from './Icon'
import {packPdfMarks} from './pdfMarks'
import {registerPdf} from './workspaceSearch'
import {pdfRequest} from './pdfChapters'
import {PdfTranslation} from './PdfTranslation'
import {PdfExcerpts, PdfNavigation, type PdfMode, type PdfNavigator} from './PdfNavigation'
import {MarkButtons, MarkPanel, useAnnotations} from './Annotations'

const actions = ['highlight', 'note', 'terminal', 'append', 'choose', 'translate'] as const
const autoAppend = actions.length
interface PdfPosition {page: number; zoom?: number; left: number; top: number}
interface Reader extends PdfNavigator {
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
    links: (indices: Uint32Array, mark?: number) => void, position?: Partial<PdfPosition>): Promise<Reader>
}
interface Props {groupId: string; path: string; page?: number; onPage: (path: string, page: number) => void; active: boolean; onActivate: () => void}

export function PdfCard(props: Props) {
  const {root} = useDesk()
  const positionKey = 'wuwei.pdf.view.' + JSON.stringify([root, props.groupId, props.path])
  return <PdfReader key={positionKey} {...props} root={root} positionKey={positionKey} />
}

async function readBacklinks(path: string, signal: AbortSignal) {
  const results = await Promise.all(referenceQueries(path).map(q => post<QueryResult>('query', {mode:'grep', q, limit:100}, signal)))
  const notes = new Set(results.flatMap(result => (result.items ?? []).map(item => item.path).filter(p => /\.md$/i.test(p))))
  const refs = await Promise.all([...notes].map(async p => pdfReferences(await readNote(p, signal), path)))
  const excerpts = refs.flatMap(r => r.excerpts).sort((a, b) => a.page - b.page || a.path.localeCompare(b.path) || a.line - b.line)
  return {excerpts, all:[...excerpts, ...refs.flatMap(r => r.citations)]}
}

function PdfReader({positionKey, groupId, path, page: requested, onPage, root, active, onActivate}: Props & {root: string; positionKey: string}) {
  const [saved] = useState(() => readStorage<PdfPosition | null>(positionKey, null))
  const page = requested ?? (saved && Number.isSafeInteger(saved.page) && saved.page > 0 ? saved.page : 1)
  const [translating, setTranslating] = useState(false)
  const [navigation, setNavigation] = useState<PdfMode>()
  const [choices, setChoices] = useState<'all' | {links: Backlink[]; mark?: number}>()
  const [areaMode, setAreaMode] = useState(false)
  const [box, setBox] = useState<number[]>()
  const directoryOpen = !!navigation && navigation !== 'search'
  const card = useRef<HTMLDivElement>(null)
  const offset = useRef(0)
  const [sectionTop, setSectionTop] = useState(0)
  const trackSection = useEffectEvent((top: number, scale: number) => {
    // Darkline leaves 24 viewport pixels above a destination. Keep saved offsets unchanged.
    offset.current = Math.ceil(top + 24 / scale)
    if (navigation === 'outline' || navigation === 'bookmarks' || navigation === 'summary') setSectionTop(offset.current)
  })
  function navigate(mode?: PdfMode) {
    onActivate()
    setChoices(undefined)
    setSectionTop(offset.current)
    setNavigation(mode)
    if (mode) { setAreaMode(false); setBox(undefined) }
  }
  const [frame, setFrame] = useState<ReaderWindow>()
  const [view, setView] = useState({page, first: page, last: page, count: 0, zoom: 0, selected: false, back:false, forward:false})
  const [error, setError] = useState('')
  const [reader, setReader] = useState<Reader>()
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
      !card.current?.contains(e.target) || !e.target.closest('.pdf-controls,.pdf-area'))) return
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
    const unregister = registerPdf(root, groupId, path, {pages: view.count, text: n => reader.page_text(n),
      request: async (req, attached) => {
        const result = await pdfRequest(req, reader, view.count, {page:shown.current!, top:offset.current}, attached)
        if (req.query && attached()) {
          clearTimeout(timer)
          timer = window.setTimeout(() => reader.show_match(0, 0, 0), 4500)
        }
        return result
      }})
    return () => { clearTimeout(timer); unregister() }
  }, [reader, view.count, root, groupId, path])
  const current = useRef({page, onPage})
  current.current = {page, onPage}
  const shown = useRef(requested)
  const source = excerpts?.source?.path === path ? excerpts.source : undefined
  const {revision} = useDesk()
  const backlinks = useQuery({
    queryKey: ['pdf-backlinks', root, path, revision],
    queryFn: ({signal}) => readBacklinks(path, signal), retry: false,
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
  useEffect(() => {
    if (!reader) return
    const texts: string[] = [], positions: number[] = []
    backlinks.data?.excerpts.forEach((link, i) => {
      if (link.page > view.last || link.last < view.first) return
      texts.push(link.text)
      positions.push(i, link.page, link.last, link.hint[0] ?? NaN, link.hint[1] ?? NaN, link.hint[2] ?? NaN, link.hint[3] ?? NaN)
    })
    reader.set_links(texts, new Float32Array(positions))
  }, [reader, backlinks.data, view.first, view.last])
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
    state.begin({quote:text.trim() || tr('框选区域'), area:true, page:rect[0], lines:Array.from(rect)}, 'append')
  })

  useEffect(() => {
    if (!frame) return
    const ctl = new AbortController()
    const {signal} = ctl
    let pending: PdfPosition | undefined, timer: number | undefined
    function flush() {
      clearTimeout(timer)
      timer = undefined
      if (!pending) return
      try { localStorage.setItem(positionKey, JSON.stringify(pending)) } catch {}
      pending = undefined
    }
    window.addEventListener('pagehide', flush, {signal})
    window.addEventListener('wuwei:flush-reading', flush, {signal})
    // The frame takes focus on startup. Activate the card only on actual input.
    frame.addEventListener('pointerdown', activate, {capture: true, signal})
    frame.addEventListener('keydown', activate, {capture: true, signal})
    async function load(host: ReaderWindow) {
      if (!host.openPdf) throw Error(tr('无法加载 Darkline 阅读器'))
      const bytes = await pdfBytes(root, path, signal)
      if (signal.aborted) return
      const initial = current.current.page
      // An explicit page link wins over the old offset, but keeps the preferred zoom.
      let position: Partial<PdfPosition> = {}
      if (saved?.zoom && Number.isFinite(saved.zoom) && saved.zoom > 0) position.zoom = saved.zoom
      if (saved?.page === initial && Number.isFinite(saved.left) && Number.isFinite(saved.top)) {
        position.left = saved.left
        position.top = saved.top
      }
      const handle = await host.openPdf(bytes, initial, (n, count, scale, selected, first, last, fitWidth, left, top, back, forward) => {
        if (signal.aborted || !host.innerWidth || !host.innerHeight) return
        const next = {page: n, zoom: fitWidth ? undefined : scale, left, top}
        trackSection(top, scale)
        if (next.page !== position.page || next.zoom !== position.zoom || left !== position.left || top !== position.top) {
          position = pending = next
          timer ??= window.setTimeout(flush, 350)
        }
        const zoom = Math.round(scale * 100)
        setView(prev => prev.page === n && prev.count === count && prev.zoom === zoom && prev.selected === selected && prev.first === first && prev.last === last
          && prev.back === back && prev.forward === forward ? prev : {page: n, count, zoom, selected, first, last, back, forward})
        if (shown.current !== n) {
          shown.current = n
          current.current.onPage(path, n)
        }
      }, (quote, lines, action, context, message) => {
        if (!signal.aborted) capture(quote, lines, action, context, message)
      }, index => { if (!signal.aborted) edit(index) }, (...args) => { if (!signal.aborted) region(...args) },
      found => { if (!signal.aborted) setMissed(!found) },
      (indices, mark) => { if (!signal.aborted) hit(indices, mark) }, position)
      if (signal.aborted) return
      setReader(handle)
      if (current.current.page !== initial) handle.jump(current.current.page)
    }
    load(frame).catch(e => { if (!signal.aborted) setError(errorText(e)) })
    return () => { ctl.abort(); flush(); setReader(undefined) }
  }, [frame, root, path, positionKey, saved])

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
    if (view.count && active) localStorage.setItem('wuwei.page.' + JSON.stringify([root, path]), JSON.stringify([view.page, view.count]))
  }, [root, path, active, view.page, view.count])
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
          onClick={() => excerpts.receive()}><Icon name="quote" />
          <span>{receiver.path.split('/').at(-1)!.replace(/\.md$/i,'')}</span><Icon name="close" /></button>}
        <button className="icon-button" disabled={!reader} aria-expanded={directoryOpen}
          title={tr('章节目录')} aria-label={tr('PDF 目录')}
          onClick={() => navigate(directoryOpen ? undefined : 'outline')}><Icon name="list" /></button>
        <button className="icon-button" disabled={!reader} aria-expanded={navigation === 'search'} aria-label={tr('搜索正文')}
          title={tr('搜索正文') + (navigator.platform.startsWith('Mac') ? ' (⌘F)' : ' (Ctrl+F)')}
          onClick={() => navigate(navigation === 'search' ? undefined : 'search')}><Icon name="search" /></button>
        <button className="icon-button" title={tr('后退')} aria-label={tr('PDF 后退')} disabled={!view.back} onClick={() => reader?.history(false)}><Icon name="undo" /></button>
        <button className="icon-button" title={tr('前进')} aria-label={tr('PDF 前进')} disabled={!view.forward} onClick={() => reader?.history(true)}><Icon name="redo" /></button>
        <button className="icon-button" title={tr('上一页')} aria-label={tr('上一页')} disabled={view.page <= 1} onClick={() => jump(view.page - 1)}><Icon name="left" /></button>
        <input key={view.page} aria-label={tr('PDF 页码')} inputMode="numeric" defaultValue={view.page}
          onFocus={e => e.currentTarget.select()}
          onKeyDown={e => {
            e.stopPropagation()
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') { e.currentTarget.value = String(view.page); e.currentTarget.blur() }
          }}
          onBlur={e => { jump(Number(e.currentTarget.value)); e.currentTarget.value = String(view.page) }} />
        <span title={tr('累计阅读 {0} 分钟', minutes)}> / {view.count} · {Math.round(view.page * 100 / view.count)}%</span>
        <button className="icon-button" title={tr('下一页')} aria-label={tr('下一页')} disabled={view.page >= view.count} onClick={() => jump(view.page + 1)}><Icon name="right" /></button>
        <button className="icon-button" title={tr('缩小')} aria-label={tr('缩小')} onClick={() => reader?.zoom(-1)}><Icon name="minus" /></button>
        <button className="pdf-fit" title={tr('适应宽度')} aria-label={tr('适应宽度')} onClick={() => reader?.zoom(0)}>{view.zoom}%</button>
        <button className="icon-button" title={tr('放大')} aria-label={tr('放大')} onClick={() => reader?.zoom(1)}><Icon name="plus" /></button>
        <button className="icon-button" aria-pressed={areaMode} disabled={state.disabled || !excerpts || excerpts.busy}
          aria-label={tr('框选')} title={areaMode ? tr('取消框选') : state.binding ? tr('绑定到这里') : tr('框选后追加到笔记')}
          onClick={() => { navigate(); setAreaMode(!areaMode); setBox(undefined) }}><Icon name="selectArea" /></button>
        {native && <button className="icon-button" aria-expanded={translating} disabled={!reader}
          title={tr('整页翻译')} aria-label={tr('整页翻译')}
          onClick={() => { onActivate(); setTranslating(!translating) }}><Icon name="languages" /></button>}
        {state.binding && <button className="text-button" onClick={() => reader?.next_match()}>{tr('下一处')}</button>}
        {!!backlinks.data?.excerpts.length && <button className="icon-button" aria-expanded={!!choices}
          aria-label={tr('摘录 {0}', backlinks.data.excerpts.length)}
          title={tr('摘录 {0}', backlinks.data.excerpts.length) + ' · ' + tr('查看引用此 PDF 的笔记')}
          onClick={() => showExcerpts(choices ? undefined : 'all')}>
          <Icon name="quote" /></button>}
        <MarkButtons state={state} active={active} selected={view.selected} pdf frame={frame} capture={action => {
          if (view.selected) reader?.capture(actions.indexOf(action))
          else state.begin({quote: '', page: view.page}, 'note')
        }} />
      </div>}
      <MarkPanel state={state} active={active} ready={!!reader} pdf position={m => (m.page! - 1) / Math.max(1, view.count - 1)}
        visible={m => m.page === view.page} search={text => reader?.search_quote(text)} jump={m => reader?.jump(m.page!, m.lines?.[2])} />
      {backlinks.error && <div className="mark-issue">{tr('读取关联笔记失败 · {0}', errorText(backlinks.error))}</div>}
      {missed && <div className="pdf-excerpt-miss" role="status">{tr('无法唯一定位摘录原文')}</div>}
      {!view.count && <div className="pdf-status" role={error ? 'alert' : 'status'}>{error ? tr('无法打开 PDF · {0}', error) : tr('正在打开 PDF…')}</div>}
      <div className="pdf-spread">
      <div className="pdf-primary">
      {choices && <PdfExcerpts links={choices === 'all' ? backlinks.data?.excerpts ?? [] : choices.links}
        page={view.page} follow={follow} close={() => setChoices(undefined)}
        edit={chosenMark && (() => { state.edit(chosenMark); setChoices(undefined) })}
        source={link => {
          setChoices(undefined)
          excerpts?.preview({...link, path:link.pdf, start:0, end:Array.from(link.text).length, selection:false})
        }} />}
      {navigation && reader && <PdfNavigation reader={reader} page={view.page} top={sectionTop} count={view.count}
        bookmarkKey={'wuwei.pdf.bookmarks.' + JSON.stringify([root,path])} marks={marks} links={backlinks.data?.all ?? []}
        follow={follow} flash={state.setFlash}
        mode={navigation} change={navigate} />}
      <div className="pdf-window">
      <iframe title={'Darkline · ' + path} src="./assets/darkline/frame.html"
        onLoad={e => setFrame(e.currentTarget.contentWindow as ReaderWindow)} />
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

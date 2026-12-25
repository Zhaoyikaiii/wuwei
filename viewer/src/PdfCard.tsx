import {useEffect, useEffectEvent, useRef, useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {Desktop, type QueryResult} from './mygo'
import {excerptQuery, noteExcerpts, type Backlink} from './excerpt'
import {errorText, native, pdfBytes, post, readStorage} from './api'
import {readNote, useDesk} from './desk'
import {tr} from './i18n'
import {Icon} from './Icon'
import {packPdfMarks} from './pdfMarks'
import {registerPdf} from './workspaceSearch'
import {PdfTranslation} from './PdfTranslation'
import {MarkButtons, MarkPanel, useAnnotations} from './Annotations'

const actions = ['highlight', 'note', 'terminal', 'append', 'choose', 'translate'] as const
interface PdfPosition {page: number; zoom?: number; left: number; top: number}
interface Reader {
  page_text(page: number): string
  jump(page: number, top?: number): void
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
    fitWidth: boolean, left: number, top: number) => void,
    selection: (text: string, lines: Float32Array, action: number, context: string, error: string) => void, edit: (index: number) => void,
    area: (rect: Float32Array, text: string, width: number, height: number, pixels: Uint8Array) => void, excerpt: (found: boolean) => void,
    links: (indices: Uint32Array, mark?: number) => void, position?: Partial<PdfPosition>): Promise<Reader>
}
interface Props {groupId: string; path: string; page?: number; onPage: (path: string, page: number) => void; active: boolean; onActivate: () => void}

export function PdfCard(props: Props) {
  const {root} = useDesk()
  const positionKey = 'wuwei.pdf.view.' + JSON.stringify([root, props.groupId, props.path])
  return <PdfReader key={positionKey} {...props} root={root} positionKey={positionKey} />
}

async function readBacklinks(path: string, signal: AbortSignal) {
  const q = excerptQuery(path)
  const result = await post<QueryResult>('query', {mode: 'grep', q: q.slice(-1000), limit: 100}, signal)
  const links = await Promise.all((result.items ?? []).filter(item => /\.md$/i.test(item.path)).map(async item =>
    noteExcerpts(await readNote(item.path, signal), path)))
  return links.flat().sort((a, b) => a.page - b.page || a.path.localeCompare(b.path) || a.line - b.line)
}

function PdfReader({positionKey, groupId, path, page: requested, onPage, root, active, onActivate}: Props & {root: string; positionKey: string}) {
  const [saved] = useState(() => readStorage<PdfPosition | null>(positionKey, null))
  const page = requested ?? (saved && Number.isSafeInteger(saved.page) && saved.page > 0 ? saved.page : 1)
  const [translating, setTranslating] = useState(false)
  const [frame, setFrame] = useState<ReaderWindow>()
  const [view, setView] = useState({page, first: page, last: page, count: 0, zoom: 0, selected: false})
  const [error, setError] = useState('')
  const [reader, setReader] = useState<Reader>()
  useEffect(() => {
    if (!reader || !view.count) return
    return registerPdf(root, groupId, path, {pages: view.count, text: n => reader.page_text(n)})
  }, [reader, view.count, root, groupId, path])
  const [areaMode, setAreaMode] = useState(false)
  const [box, setBox] = useState<number[]>()
  const [crop, setCrop] = useState<{url: string; lines: number[]; text: string}>()
  const [ocr, setOcr] = useState(false)
  const current = useRef({page, onPage})
  current.current = {page, onPage}
  const shown = useRef(requested)
  const state = useAnnotations(path, () => reader?.clear_selection())
  const {marks, excerpts} = state
  const source = excerpts?.source?.path === path ? excerpts.source : undefined
  const {revision} = useDesk()
  const backlinks = useQuery({
    queryKey: ['pdf-backlinks', root, path, revision],
    queryFn: ({signal}) => readBacklinks(path, signal), retry: false,
  })
  const [choices, setChoices] = useState<{links: Backlink[]; mark?: number}>()
  const follow = (link: Backlink) => { setChoices(undefined); excerpts?.follow(link) }
  const hit = useEffectEvent((indices: Uint32Array, mark?: number) => {
    const links = Array.from(indices, i => backlinks.data?.[i]).filter((l): l is Backlink => !!l)
    if (links.length === 1 && mark === undefined) follow(links[0])
    else if (links.length) setChoices({links, mark})
  })
  useEffect(() => { setChoices(undefined) }, [backlinks.data, marks])
  useEffect(() => {
    if (!reader) return
    const texts: string[] = [], positions: number[] = []
    backlinks.data?.forEach((link, i) => {
      if (link.page > view.last || link.last < view.first) return
      texts.push(link.text)
      positions.push(i, link.page, link.last, link.hint[0] ?? NaN, link.hint[1] ?? NaN)
    })
    reader.set_links(texts, new Float32Array(positions))
  }, [reader, backlinks.data, view.first, view.last])
  const [missed, setMissed] = useState(false)
  const capture = useEffectEvent((quote: string, lines: Float32Array, action: number, context: string, message: string) => {
    if (message || !quote || !lines.length) state.setIssue(message || tr('请选择可提取的 PDF 文字'))
    else state.begin({quote, page: lines[0], lines: Array.from(lines), context}, actions[action])
  })
  const edit = useEffectEvent((index: number) => state.edit(marks[index]))
  const activate = useEffectEvent(onActivate)
  const region = useEffectEvent((rect: Float32Array, text: string, width: number, height: number, pixels: Uint8Array) => {
    if (!rect.length) { state.setIssue(tr('请在同一页内框选')); return }
    const canvas = document.createElement('canvas')
    canvas.width = width; canvas.height = height
    canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(pixels), width, height), 0, 0)
    setCrop({url: canvas.toDataURL(), lines: Array.from(rect), text})
    setAreaMode(false)
    state.setIssue('')
  })
  async function recognize() {
    setOcr(true)
    try {
      const text = await Desktop.recognizeCrop(crop!.url.split(',')[1])
      if (!text) throw Error(tr('未识别到文字'))
      setCrop({...crop!, text})
      state.setIssue('')
    } catch (e) { state.setIssue(errorText(e)) }
    finally { setOcr(false) }
  }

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
      const handle = await host.openPdf(bytes, initial, (n, count, scale, selected, first, last, fitWidth, left, top) => {
        if (signal.aborted || !host.innerWidth || !host.innerHeight) return
        const next = {page: n, zoom: fitWidth ? undefined : scale, left, top}
        if (next.page !== position.page || next.zoom !== position.zoom || left !== position.left || top !== position.top) {
          position = pending = next
          timer ??= window.setTimeout(flush, 350)
        }
        const zoom = Math.round(scale * 100)
        setView(prev => prev.page === n && prev.count === count && prev.zoom === zoom && prev.selected === selected && prev.first === first && prev.last === last
          ? prev : {page: n, count, zoom, selected, first, last})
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
    <div className="pdf-card">
      {view.count > 0 && <div className="pdf-controls">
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
        <button className="text-button" aria-pressed={areaMode} disabled={state.disabled || !!crop}
          onClick={() => { setAreaMode(!areaMode); setBox(undefined) }}>{areaMode ? tr('取消') : tr('框选')}</button>
        {native && <button className="text-button" aria-expanded={translating} disabled={!reader}
          onClick={() => { onActivate(); setTranslating(!translating) }}>{tr('整页翻译')}</button>}
        {state.binding && <button className="text-button" onClick={() => reader?.next_match()}>{tr('下一处')}</button>}
        {!!backlinks.data?.length && <button className="text-button pdf-backlinks" aria-expanded={!!choices} title={tr('查看引用此 PDF 的笔记')}
          onClick={() => setChoices(choices ? undefined : {links: backlinks.data!})}>
          <Icon name="quote" />{tr('摘录 {0}', backlinks.data.length)}</button>}
        <MarkButtons state={state} active={active} selected={view.selected} pdf frame={frame} capture={action => {
          if (view.selected) reader?.capture(actions.indexOf(action))
          else state.begin({quote: '', page: view.page}, 'note')
        }} />
      </div>}
      <MarkPanel state={state} active={active} ready={!!reader} pdf position={m => (m.page! - 1) / Math.max(1, view.count - 1)}
        visible={m => m.page === view.page} search={text => reader?.search_quote(text)} jump={m => reader?.jump(m.page!, m.lines?.[2])} />
      {backlinks.error && <div className="mark-issue">{tr('读取关联笔记失败 · {0}', errorText(backlinks.error))}</div>}
      {choices && <aside className="mark-margin pdf-references" onKeyDown={e => { if (e.key === 'Escape') setChoices(undefined) }}>
        <header>{tr('关联笔记')}<button className="icon-button" aria-label={tr('关闭')} onClick={() => setChoices(undefined)}><Icon name="close" /></button></header>
        {choices.mark !== undefined && marks[choices.mark] && <button onClick={() => { state.edit(marks[choices.mark!]); setChoices(undefined) }}>{tr('编辑标注')}</button>}
        {choices.links.map(link => <button key={link.path + ':' + link.line} title={link.path} onClick={() => follow(link)}>
          <small>{tr('第 {0} 页', link.page)} · {link.title}</small>{link.quote.slice(0, 96)}
        </button>)}
      </aside>}
      {missed && <div className="pdf-excerpt-miss" role="status">{tr('无法唯一定位摘录原文')}</div>}
      {!view.count && <div className="pdf-status" role={error ? 'alert' : 'status'}>{error ? tr('无法打开 PDF · {0}', error) : tr('正在打开 PDF…')}</div>}
      <div className="pdf-spread">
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
      {translating && reader && <PdfTranslation root={root} reader={reader} page={view.page} active={active}
        close={() => setTranslating(false)} />}
      </div>
      {crop && <section className="mark-panel">
        <header>{tr('区域批注')}<button className="text-button" disabled={ocr} onClick={() => setCrop(undefined)}>{tr('取消')}</button></header>
        <img className="pdf-crop" src={crop.url} alt={tr('框选区域')} />
        <textarea rows={3} aria-label={tr('区域文字')} value={crop.text} disabled={ocr}
          onChange={e => setCrop({...crop, text: e.currentTarget.value})} />
        <footer>
          <a className="text-button" download={'page-' + crop.lines[0] + '.png'} href={crop.url}>{tr('下载截图')}</a>
          {native && navigator.platform.startsWith('Win') && <button disabled={ocr} className="plain-button" onClick={() => void recognize()}>{ocr ? tr('识别中…') : tr('识别文字')}</button>}
          <button disabled={ocr} className="primary-button" onClick={() => {
            state.begin({quote: crop.text.trim() || tr('框选区域'), page: crop.lines[0], area: true, lines: crop.lines}, 'note')
            setCrop(undefined)
          }}>{tr('添加批注')}</button>
        </footer>
      </section>}
    </div>
  )
}

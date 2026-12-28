import {useLanguage} from './Language'
import {TextActions, TranslateSelection} from './AuxiliaryModel'
import {createPortal, flushSync} from 'react-dom'
import {tr} from './i18n.ts'
import {memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useSyncExternalStore, useState, type ReactNode, type CSSProperties, type RefObject, type MouseEvent} from 'react'
import {useDesk} from './desk'
import {copyText, native, readStorage, type Document} from './api'
import {format, nodeColor, nodeTypeLabel, type GlobalNode} from './globalTypes'
import {Icon} from './Icon'
import {CardEditor, type Edit, type SourceFindTarget} from './CardEditor'
import {CardRelationQuery} from './Search'
import {writingInset} from './writingViewport'
import {FocusWriter, TypewriterToggle, WriterStats} from './WritingTools'
import {projectTaskFolder} from './queryBuilder'
import {Properties} from './Properties'
import type {CanvasDraft} from './canvasDraft'
import {activeBlock, appendParagraph, cursorKey, deferParagraphs, liveBlock, normalize, openGap, previewDocument, revealCaret, writingBody, type ActiveBlock} from './livePreview'
import type {Command, EditorView} from '@codemirror/view'
import type {BlockSpan} from './markdown'
import {WritingOverlay} from './WritingOverlay'
import {blockAfterGap, clickedOffset, textOffset} from './previewSelection'
import {useBlockTools} from './BlockTools'
import {Reading} from './Reading'
import {headingOffset} from './outline'
import {ActiveReader} from './NoteOutline'
import {NoteAnnotations} from './NoteAnnotations'
import {ReceiveExcerpts, useExcerpts} from './ExcerptPicker'
import {pdfExcerpt} from './excerpt'
import {MarkRequest, MarkToolbar} from './Annotations'
import {
  clearHighlightsInElement, findTextMatches, highlightMatchesInElement,
  initialMatchIndex, stepMatchIndex, type DomHighlightMatch, type FindDirection,
} from './noteFind'
import {useView} from './store'

export interface Connections { incoming: Map<string, string[]>; outgoing: Map<string, string[]> }
interface NoteContentProps { groupId: string; note: GlobalNode; cards: Map<string, GlobalNode>; links: Connections; revision: number; visible: boolean; open: (path: string) => void }

const interactive = 'a,button,input,summary,textarea,select,.note-embed,.inline-source'

interface Preview extends ActiveBlock {page: Document; tokens: ReturnType<typeof previewDocument>['tokens']; pointer?: boolean}

export const CanvasReading = memo(function CanvasReading({groupId, session, current, blocked, open, cursor, fresh, visible, count, showLinks}: {
  groupId: string; session: CanvasDraft; current: Document; blocked: boolean; open: (path: string) => void; cursor: RefObject<number>
  fresh: boolean; visible: boolean; count: number; showLinks: () => void
}) {
  const {locale} = useLanguage()
  const [edit, setEdit] = useState<Edit>(), lastText = useRef(''), bodyRef = useRef<HTMLDivElement>(null)
  const [frame, setFrame] = useState<Preview>(), view = useRef<EditorView | null>(null)
  const [suspended, setSuspended] = useState(false)
  const {root} = useDesk()
  const tools = useBlockTools(session, blocked)
  const positions = 'wuwei.reading.v1.' + JSON.stringify([root, groupId])
  const scrollTop = useRef(0), restoredScroll = useRef(false), folds = useRef<boolean[]>([])
  // 切换标签时暂留排版。只释放持续隐藏的阅读内容，编辑器和草稿始终保留。
  useLayoutEffect(() => {
    if (visible || edit || suspended) return
    const timer = window.setTimeout(() => {
      folds.current = Array.from(bodyRef.current!.querySelectorAll('details'), el => el.open)
      setSuspended(true)
    }, 2500)
    return () => clearTimeout(timer)
  }, [visible, edit, suspended])
  useLayoutEffect(() => {
    if (!visible) return
    const body = bodyRef.current!, viewport = body.closest<HTMLElement>('.card-body-scroll')!
    let save: number | undefined
    const previous = () => {
      const list = readStorage<[string, number][]>(positions, [], true)
      return Array.isArray(list) ? list.filter(item => Array.isArray(item) && Number.isFinite(item[1])) : []
    }
    const flush = () => {
      if (save === undefined) return
      window.clearTimeout(save)
      save = undefined
      const entries = previous().filter(([path]) => path !== current.path)
      entries.unshift([current.path, scrollTop.current])
      try {
        (native ? localStorage : sessionStorage).setItem(positions, JSON.stringify(entries.slice(0, 80)))
        window.dispatchEvent(new Event('wuwei:layout-changed'))
      } catch {}
    }
    if (suspended) {
      body.querySelectorAll('details').forEach((el, i) => { if (i < folds.current.length) el.open = folds.current[i] })
      viewport.scrollTop = scrollTop.current
      setSuspended(false)
    }
    if (!suspended && !cursor.current && !viewport.scrollTop) {
      const saved = previous().find(([path]) => path === current.path)
      if (saved) {
        restoredScroll.current = true
        viewport.scrollTop = saved[1]
      }
    }
    const remember = () => {
      scrollTop.current = Math.max(0, viewport.scrollTop - writingInset(viewport))
      window.clearTimeout(save)
      save = window.setTimeout(flush, 350)
    }
    viewport.addEventListener('scroll', remember)
    window.addEventListener('pagehide', flush)
    window.addEventListener('wuwei:flush-reading', flush)
    return () => {
      window.removeEventListener('wuwei:flush-reading', flush)
      viewport.removeEventListener('scroll', remember)
      window.removeEventListener('pagehide', flush)
      flush()
    }
  }, [visible, suspended, positions, current.path])
  useLayoutEffect(() => {
    if (!cursor.current) {
      const saved = readStorage<number[] | null>(cursorKey(root, current.path, groupId), null)
        ?? readStorage<number[]>(cursorKey(root, current.path), [])
      if (Array.isArray(saved) && saved[1] === normalize(current.content).length && Number.isInteger(saved[0]) && saved[0] >= 0 && saved[0] <= saved[1]) cursor.current = saved[0]
    }
    if (!cursor.current || fresh || restoredScroll.current) return
    const viewport = bodyRef.current!.closest<HTMLElement>('.card-body-scroll')
    if (!viewport) return
    const line = normalize(current.content).slice(0, cursor.current).split('\n').length
    const block = Array.from(bodyRef.current!.querySelectorAll<HTMLElement>('[data-source-line]')).reverse().find((n) => Number(n.dataset.sourceLine) <= line)
    if (block) viewport.scrollTop = headingOffset(viewport, block) - 12
  }, [])
  const finish = useCallback(() => { setEdit(undefined); setFrame(undefined) }, [])
  const editing = edit && !blocked && lastText.current === current.content ? edit : undefined
  useEffect(() => { if (edit && !editing) finish() }, [edit, editing])

  const begin = useCallback((position?: number, start?: Edit['start']) => {
    if (blocked) return
    const current = session.snapshot().doc!, body = writingBody(current.content, position === undefined)
    const offset = position === undefined ? body.doc.length : Math.max(0, Math.min(position - body.offset, body.doc.length))
    const preview: Edit['preview'] = (doc, block, pointer) => {
      const {text, tokens} = previewDocument(doc)
      const next = {
        page: {...current, content: body.prefix + text}, tokens, heading: block.heading, pointer,
        from: body.offset + block.from, to: body.offset + block.to,
      }
      // Remove the old rendered paragraphs in the same frame that CodeMirror
      // adds them to the selection, before the next mousemove is hit-tested.
      if (pointer) flushSync(() => setFrame(next))
      else setFrame(next)
    }
    lastText.current = current.content
    preview(body.doc, activeBlock(body.doc, offset, offset))
    setEdit({body, offset, view, preview, start})
  }, [session, blocked])
  useEffect(() => { if (fresh) begin() }, [fresh, begin])
  useEffect(() => {
    if (blocked) return
    const panel = bodyRef.current!.closest<HTMLElement>('.card-body-scroll')!
    const resume = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.target !== panel || event.key !== 'Enter' || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return
      event.preventDefault()
      begin(cursor.current)
    }
    panel.addEventListener('keydown', resume)
    return () => panel.removeEventListener('keydown', resume)
  }, [begin, blocked, cursor])

  const preview = editing && frame, page = preview?.page ?? current, asleep = suspended && !visible
  useLayoutEffect(() => {
    // CodeMirror already scrolls at the viewport edges during a drag.
    if (!preview || preview.pointer) return
    const editor = view.current
    if (editor) revealCaret(editor)
  }, [preview])
  useLayoutEffect(() => {
    if (!editing || !visible) return
    return deferParagraphs(bodyRef.current!)
  }, [editing, visible, preview?.tokens])
  const content = page.content
  function formatSelection(range: Range, run: Command) {
    const cm = view.current
    if (cm?.contentDOM.contains(range.commonAncestorContainer)) {
      if (!cm.state.selection.main.empty) { run(cm); cm.focus() }
      return
    }
    const block = range.startContainer.parentElement?.closest<HTMLElement>('.inline-block')
    if (!block || !block.contains(range.endContainer) || !bodyRef.current?.contains(block)) return
    const body = writingBody(current.content, false)
    const line = Number(block.dataset.sourceLine) - body.prefix.split('\n').length + 1
    if (line < 1 || line > body.doc.lines) return
    const pos = body.doc.line(line).from, span = activeBlock(body.doc, pos, pos)
    const raw = body.doc.sliceString(pos, span.to)
    const a = textOffset(block, range.startContainer, range.startOffset, raw)
    const b = textOffset(block, range.endContainer, range.endOffset, raw)
    if (a === undefined || b === undefined || b <= a || raw.slice(a, b) !== range.toString()) return
    window.getSelection()?.removeAllRanges()
    const format: Command = v => {
      v.dispatch({selection: {anchor: pos + a, head: pos + b}})
      v.focus()
      return run(v)
    }
    if (cm && cm.state.doc.eq(body.doc)) format(cm)
    else begin(body.offset + pos + a, format)
  }
  function startBetween(event: MouseEvent<HTMLDivElement>) {
    const article = event.currentTarget.firstElementChild
    if (blocked || event.button !== 0 || !(article instanceof HTMLElement)) return
    const el = event.target
    const next = el === article ? blockAfterGap(article, event.clientY)
      : el instanceof HTMLElement && el.matches('.reading-gap') ? el : null
    if (!next) return
    const cm = view.current, body = editing?.body ?? writingBody(content, false)
    const doc = cm?.state.doc ?? body.doc
    const headerLines = body.prefix.split('\n').length - 1
    const blank = next.matches('.reading-gap')
    let pos: number
    if (blank) {
      const rect = next.getBoundingClientRect(), rows = Number(next.getAttribute('data-rows'))
      // 段距对应上一个段落后的首个空行，余下的行按画布缩放后的高度定位。
      const row = el === article ? -1 : Math.min(rows - 1, Math.floor((event.clientY - rect.top) * rows / rect.height))
      const start = next.getAttribute('data-gap-start')
      const first = start === null ? 1 : content.slice(0, Number(start)).split('\n').length - headerLines + 2
      pos = doc.line(first + row).from
    } else {
      const line = cm && next === cm.dom.parentElement
        ? doc.lineAt(cm.state.field(liveBlock).from).number
        : Number(next.getAttribute('data-source-line')) - headerLines
      if (!(line > 1 && line <= doc.lines) || doc.line(line - 1).length) return
      pos = doc.line(line - 1).from
    }
    event.preventDefault()
    if (!cm) return begin(body.offset + pos, blank ? undefined : openGap)
    cm.dispatch({selection: {anchor: pos}, scrollIntoView: true})
    if (!blank) openGap(cm)
    cm.focus()
  }
  const handlers = useMemo(() => {
    function bodyPosition(cm: EditorView, at: number) {
      const prefix = editing!.body.offset
      const delta = at > prefix + cm.state.field(liveBlock).from ? cm.state.doc.length + prefix - content.length : 0
      return at - prefix + delta
    }
    function toggleTask(at: number, checked: boolean) {
      const cm = view.current, insert = checked ? 'x' : ' '
      if (cm && editing) {
        const from = bodyPosition(cm, at)
        if (/^[ xX]$/.test(cm.state.sliceDoc(from, from + 1))) cm.dispatch({changes: {from, to: from + 1, insert}})
      } else if (session.snapshot().doc?.content === content && /^[ xX]$/.test(content[at])) {
        session.replace(content.slice(0, at) + insert + content.slice(at + 1))
      }
    }
    function block(node: ReactNode, span: BlockSpan, index: number) {
      return (
        <div key={index} className="inline-block" data-source-line={span.line} tabIndex={editing ? -1 : undefined}
          onMouseDown={e => {
            const target = e.target as Element
            if (editing && e.button === 0 && target.closest('a,button:not(.block-handle),summary,input[type=checkbox]')) e.preventDefault()
          }}
          onClick={e => {
            const control = (e.target as Element).closest(interactive)
            if (control?.matches('a,button') && editing) finish()
            if (blocked || control || !window.getSelection()?.isCollapsed) return
            const offset = clickedOffset(e.currentTarget, e.clientX, e.clientY, normalize(content.slice(span.start, span.end)))
            const cm = view.current
            if (!cm || !editing) return begin(normalize(content.slice(0, span.start)).length + offset)
            cm.dispatch({selection: {anchor: bodyPosition(cm, span.start) + offset}, scrollIntoView: true})
            cm.focus()
          }}>{node}{!blocked && <button type="button" className="block-handle" draggable="true" tabIndex={-1}
            title={tr('拖动移动段落')} aria-label={tr('拖动移动段落')} />}</div>
      )
    }
    return {block, toggleTask: blocked ? undefined : toggleTask}
  }, [content, editing, blocked, begin, finish, session])
  const reading = useMemo(() => {
    if (asleep) return null
    const editor = editing && <CardEditor groupId={groupId} session={session} edit={editing} heading={preview?.heading} open={open} cursor={cursor} finish={finish} changed={(v) => { lastText.current = v }} />
    return <>
      <Reading doc={page} open={open} {...handlers} live={preview && {...preview, editor}}>
        {count > 0 && <button className="text-button show-note-links" onClick={showLinks}><Icon name="link" />{tr('查看 {0} 篇关联笔记', format(count))}<Icon name="right" /></button>}
      </Reading>
      {!blocked && <button type="button" className="inline-append" aria-label={tr('在末尾写作')}
        onMouseDown={e => { if (editing) e.preventDefault() }}
        onClick={() => view.current ? appendParagraph(view.current) : begin()}>
        <span>{page.content.trim() ? tr('点击继续写作') : tr('点击开始写作')}</span>
      </button>}
    </>
  }, [asleep, page, preview, editing, groupId, session, open, cursor, finish, handlers, blocked, begin, count, showLinks, locale])
  return <div className="live-reading" data-editable={!blocked} ref={bodyRef} {...tools.events} onMouseDown={startBetween} onBlur={event => {
    const body = event.currentTarget, editor = view.current
    if (!editor || body.contains(event.relatedTarget)) return
    requestAnimationFrame(() => {
      // Keep the selected range and undo stack while the translation bubble owns focus.
      if (editor === view.current && !body.contains(document.activeElement) && !document.activeElement?.closest('.translation-bubble')) finish()
    })
  }}>{reading}
    {!blocked && visible && !asleep && <WritingOverlay host={bodyRef} view={view} format={formatSelection} />}
    {tools.dialog}
  </div>
})

function CopyPath({path}: {path: string}) {
  const [state, setState] = useState<'idle' | 'busy' | 'done' | 'error'>('idle')
  useEffect(() => {
    if (state !== 'done' && state !== 'error') return
    const t = window.setTimeout(() => setState('idle'), 2200)
    return () => window.clearTimeout(t)
  }, [state])
  return (
    <button className="icon-button copy-path" data-state={state} disabled={state === 'busy'}
      aria-label={state === 'done' ? tr('已复制路径') : state === 'error' ? tr('复制路径失败') : tr('复制笔记路径')}
      title={(state === 'done' ? tr('已复制 · ') : state === 'error' ? tr('复制失败 · ') : tr('复制路径 · ')) + path}
      onClick={async () => { setState('busy'); try { await copyText(path); setState('done') } catch { setState('error') } }}><Icon name={state === 'done' ? 'check' : 'copy'} /></button>
  )
}

function DraftAlerts({session}: {session: CanvasDraft}) {
  const {recover, conflict, busy, error, loadError} = session.snapshot(), [discard, setDiscard] = useState(false)
  useEffect(() => setDiscard(false), [error])
  return (
    <>
      {loadError && <div className="draft-alert" role="alert">{loadError}<button onClick={() => void session.load()}>{tr('重新读取')}</button></div>}
      {recover && <div className="draft-alert" role="alert">{tr('上次有未保存的草稿')}<button onClick={() => session.recover(true)}>{tr('恢复草稿')}</button><button onClick={() => session.recover(false)}>{tr('放弃草稿')}</button></div>}
      {conflict && (
        <div className="draft-alert" role="alert">{tr('磁盘冲突 · 第 {0} 行起', conflict.difference.start_line)}<button disabled={busy} onClick={session.discard}>{tr('重新加载')}</button>
          <button disabled={busy} onClick={() => void session.save('overwrite')}>{tr('覆盖磁盘')}</button>
          <button disabled={busy} onClick={() => void session.save('copy')}>{tr('保留副本')}</button>
          <details><summary>{tr('查看磁盘差异')}</summary><pre>{conflict.difference.current}</pre></details>
        </div>
      )}
      {error && (
        <div className="draft-alert" role="alert">
          {error}
          {!conflict && (
            <>
              <button disabled={busy} onClick={() => void session.save()}>{tr('重试')}</button>
              <button disabled={busy} onClick={() => void session.save('copy')}>{tr('另存副本')}</button>
              <button disabled={busy} onClick={() => (discard ? session.discard() : setDiscard(true))}>{discard ? tr('确认放弃') : tr('放弃更改')}</button>
            </>
          )}
        </div>
      )}
    </>
  )
}

const pageSize = 35
const sections = () => [
  {key: 'outgoing', label: tr('链接到的笔记'), empty: tr('这篇笔记尚未链接到其他笔记。')},
  {key: 'incoming', label: tr('反向链接'), empty: tr('还没有其他笔记链接到这里。')},
] as const
type LinkProps = Pick<NoteContentProps, 'cards' | 'open'> & {paths: Record<keyof Connections, string[]>}

const RelatedList = memo(function RelatedList({paths, cards, open, query}: LinkProps & {query: string}) {
  const {locale} = useLanguage()
  const [limits, setLimits] = useState({outgoing: pageSize, incoming: pageSize})
  const groups = useMemo(() => sections().map((s) => {
    const all = paths[s.key]
    return {...s, matches: query ? all.filter((p) => p.toLowerCase().includes(query) || cards.get(p)?.title.toLowerCase().includes(query)) : all, total: all.length}
  }), [paths, cards, query, locale])
  if (query && groups.every(({matches}) => !matches.length)) return <p className="empty-inline" role="status">{tr('没有匹配的关联笔记。')}</p>
  return groups.map(({key, label, empty, matches, total}) => {
    const remaining = matches.length - limits[key]
    return (
      <section className="edge-section" key={key}>
        <h3><Icon name={key} />{label}<small>{format(matches.length)}{query && ' / ' + format(total)}</small></h3>
        {!matches.length ? <p className="empty-inline">{query ? tr('没有匹配的笔记。') : empty}</p> : (
          <ul>
            {matches.slice(0, limits[key]).map((path) => {
              const linked = cards.get(path), title = linked?.title || path, type = nodeTypeLabel(linked?.node_type || 'note')
              return (
                <li key={path}>
                  <button title={type + ' · ' + path} aria-label={title + '，' + type + '，' + path} onClick={() => open(path)}>
                    {linked ? <i className="note-dot" aria-hidden="true" style={{backgroundColor: nodeColor(linked)}} /> : <Icon name="file" />}
                    <span className="edge-title">{title}</span><Icon name="right" />
                  </button>
                </li>
              )
            })}
          </ul>
        )}
        {remaining > 0 && <button className="text-button" onClick={() => setLimits((old) => ({...old, [key]: old[key] + pageSize}))}>{tr('显示更多（还剩 {0} 篇）', format(remaining))}</button>}
      </section>
    )
  })
})

function RelatedNotes(props: LinkProps) {
  const [search, setSearch] = useState(''), query = search.trim().toLowerCase()
  return (
    <>
      <label className="card-link-search">
        <Icon name="search" />
        <input type="search" aria-label={tr('搜索关联笔记')} placeholder={tr('搜索标题或路径')} value={search} onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape' && search && !e.nativeEvent.isComposing) { e.preventDefault(); e.stopPropagation(); setSearch('') } }} />
      </label>
      <div className="note-scroll card-links-scroll" key={query}><RelatedList {...props} query={query} /></div>
    </>
  )
}

const tabs = ['document', 'properties', 'connections'] as const
type Tab = (typeof tabs)[number]
const noteModes = [['read', '阅读', 'eye'], ['edit', '编辑', 'edit'], ['source', '源码', 'code']] as const
type NoteMode = (typeof noteModes)[number][0]

function Panel({id, visible, tab, children, source, panelRef}: {id: string; visible: boolean; tab: Tab; children: ReactNode; source?: boolean; panelRef?: RefObject<HTMLDivElement | null>}) {
  const [visited, setVisited] = useState(visible)
  useEffect(() => { if (visible) setVisited(true) }, [visible])
  return (
    <div ref={panelRef} role="tabpanel" id={id} aria-labelledby={id + '-tab'} hidden={!visible}
      className={tab === 'connections' ? 'card-links' : source ? 'card-source' : 'note-scroll card-body-scroll'} tabIndex={tab === 'document' ? 0 : undefined}>
      {(visible || visited) && children}
    </div>
  )
}

const statusChip = ({uploads, busy, conflict, recover, dirty}: ReturnType<CanvasDraft['snapshot']>) =>
  uploads ? {text: tr('上传中…'), tone: 'busy'} : busy ? {text: tr('保存中…'), tone: 'busy'} : conflict ? {text: tr('冲突'), tone: 'danger'} : recover ? {text: tr('待恢复'), tone: 'warn'} : dirty ? {text: tr('未保存'), tone: 'accent'} : null

function NotePanels({groupId, note, cards, links, revision, open, active, visible}: NoteContentProps & {active: boolean}) {
  const desk = useDesk(), id = useId(), session = useMemo(() => desk.drafts.get(note.path), [desk.drafts, note.path])
  const snapshot = useSyncExternalStore(session.subscribe, session.snapshot), {doc, busy, dirty, recover, conflict, issues, loadError} = snapshot
  useEffect(() => { void session.load(revision, desk.changedPaths) }, [session, revision, desk.changedPaths])
  const cursor = useRef(0), [mode, setMode] = useState<NoteMode>('read'), [lintPanel, setLintPanel] = useState(0)
  const source = mode === 'source'
  const jump = active && desk.diagnostic?.root === desk.root && desk.diagnostic?.path === note.path
    ? desk.diagnostic : undefined
  const [tab, setTab] = useState<Tab>('document'), [linkMode, setLinkMode] = useState<'direct' | 'query'>('direct')
  const [focus, setFocus] = useState(false)
  const docPanelRef = useRef<HTMLDivElement>(null)
  const {target} = useContext(MarkRequest)
  const toolbar = useContext(MarkToolbar)
  const excerpts = useExcerpts()
  const link = excerpts?.backlink
  useEffect(() => {
    if (!active || !link || link.path !== note.path) return
    if (source || tab !== 'document') { setMode('read'); setTab('document'); return }
    if (!doc && !loadError) return
    const viewport = docPanelRef.current!
    const row = viewport.querySelector<HTMLElement>('.inline-block[data-source-line="' + link.line + '"]')
    const block = link.citation
      ? Array.from(row?.querySelectorAll<HTMLElement>('.reading-link') ?? []).find(el => el.title === link.pdf + '#page=' + link.page)
      : row?.querySelector<HTMLElement>(':scope > blockquote')
    const match = block && !link.citation && pdfExcerpt(block)
    if (block && (link.citation || (match && match.path === link.pdf && match.text === link.text && match.page === link.page))) {
      viewport.scrollTop = headingOffset(viewport, block) - viewport.clientHeight * 0.3
      block.animate([{backgroundColor: 'var(--aui-mark-flash)'}, {backgroundColor: 'transparent'}], 2600)
    } else if (!loadError) desk.setIssue(tr('摘录位置已更改，请在笔记中核对'))
    excerpts.followed()
  }, [active, link, note.path, source, tab, doc, loadError])
  useEffect(() => {
    if (active && target?.path === note.path) { setMode('read'); setTab('document') }
  }, [active, target, note.path])
  const findInputRef = useRef<HTMLInputElement>(null)
  const noteFind = useView(s => s.noteFind)
  const closeNoteFind = useView(s => s.closeNoteFind)
  const noteMotion = useView(s => s.noteMotion)
  const lastMotionSeqRef = useRef(0)

  useEffect(() => {
    if (!noteMotion || noteMotion.path !== note.path || noteMotion.seq === lastMotionSeqRef.current) return
    lastMotionSeqRef.current = noteMotion.seq
    if (noteMotion.kind === 'toggleSource') {
      if (doc && !recover) {
        setTab('document')
        setMode(source ? 'read' : 'source')
        setLintPanel(0)
      }
      return
    }
    const viewport = docPanelRef.current
    if (!viewport) return
    if (tab !== 'document') setTab('document')
    const scroller = source ? viewport.querySelector<HTMLElement>('.cm-scroller') || viewport : viewport
    switch (noteMotion.kind) {
      case 'scrollDown':
        scroller.scrollBy({top: 96, behavior: 'smooth'})
        break
      case 'scrollUp':
        scroller.scrollBy({top: -96, behavior: 'smooth'})
        break
      case 'halfPageDown':
        scroller.scrollBy({top: Math.max(160, Math.round(scroller.clientHeight * 0.5)), behavior: 'smooth'})
        break
      case 'halfPageUp':
        scroller.scrollBy({top: -Math.max(160, Math.round(scroller.clientHeight * 0.5)), behavior: 'smooth'})
        break
      case 'scrollTop':
        scroller.scrollTo({top: 0, behavior: 'smooth'})
        break
      case 'scrollBottom':
        scroller.scrollTo({top: scroller.scrollHeight, behavior: 'smooth'})
        break
      case 'prevHeading':
      case 'nextHeading': {
        const headings = Array.from(viewport.querySelectorAll<HTMLElement>('.reading h1, .reading h2, .reading h3, .reading h4, .reading h5, .reading h6'))
        if (!headings.length) break
        const offsets = headings.map(h => headingOffset(viewport, h))
        const curTop = viewport.scrollTop
        const target = noteMotion.kind === 'nextHeading'
          ? offsets.find(y => y > curTop + 20)
          : [...offsets].reverse().find(y => y < curTop - 20)
        if (target !== undefined) viewport.scrollTo({top: Math.max(0, target - 12), behavior: 'smooth'})
        break
      }
    }
  }, [noteMotion, note.path, doc, recover, tab, source])
  const findOpen = !!noteFind && noteFind.path === note.path
  const [findDir, setFindDir] = useState<FindDirection>('forward')
  const [findQuery, setFindQuery] = useState('')
  const [findIndex, setFindIndex] = useState(-1)
  const [findTotal, setFindTotal] = useState(0)
  const [findLine, setFindLine] = useState<number | null>(null)
  const [sourceFindTarget, setSourceFindTarget] = useState<SourceFindTarget | null>(null)
  const domHitsRef = useRef<DomHighlightMatch[]>([])
  const lastStepSeqRef = useRef(0)

  useEffect(() => {
    if (!findOpen || !noteFind) return
    setTab('document')
    setFindDir(noteFind.direction)
    window.requestAnimationFrame(() => {
      findInputRef.current?.focus()
      findInputRef.current?.select()
    })
  }, [findOpen, noteFind?.seq])

  const normalizedContent = useMemo(() => findOpen && source && doc ? doc.content.replace(/\r\n/g, '\n') : '', [findOpen, source, doc?.content])
  const sourceMatches = useMemo(
    () => (findOpen && source && findQuery ? findTextMatches(normalizedContent, findQuery) : []),
    [findOpen, source, findQuery, normalizedContent],
  )

  const focusDomMatch = useCallback((idx: number) => {
    const hits = domHitsRef.current
    const viewport = docPanelRef.current
    for (let i = 0; i < hits.length; i++) {
      if (i === idx) hits[i].mark.dataset.current = 'true'
      else delete hits[i].mark.dataset.current
    }
    if (idx < 0 || idx >= hits.length) {
      setFindLine(null)
      return
    }
    const target = hits[idx]
    setFindLine(target.line)
    if (viewport) {
      const top = headingOffset(viewport, target.mark)
      viewport.scrollTop = Math.max(0, top - Math.round(viewport.clientHeight * 0.34))
    }
  }, [])

  // Highlight and jump to the first (or last, for reverse ?) match whenever query, direction, or mode changes.
  useLayoutEffect(() => {
    const viewport = docPanelRef.current
    if (!findOpen || !findQuery) {
      clearHighlightsInElement(viewport)
      domHitsRef.current = []
      setFindIndex(-1)
      setFindTotal(0)
      setFindLine(null)
      setSourceFindTarget(null)
      return
    }
    if (source) {
      clearHighlightsInElement(viewport)
      domHitsRef.current = []
      const total = sourceMatches.length
      setFindTotal(total)
      if (!total) {
        setFindIndex(-1)
        setFindLine(null)
        setSourceFindTarget({query: findQuery, start: -1, end: -1, seq: Date.now()})
        return
      }
      const nextIdx = initialMatchIndex(sourceMatches.map(m => m.start), findDir, cursor.current || undefined)
      setFindIndex(nextIdx)
      const hit = sourceMatches[nextIdx]
      setFindLine(hit.line)
      setSourceFindTarget({query: findQuery, start: hit.start, end: hit.end, seq: Date.now()})
      return
    }
    setSourceFindTarget(null)
    const hits = highlightMatchesInElement(viewport, findQuery)
    domHitsRef.current = hits
    setFindTotal(hits.length)
    if (!hits.length) {
      setFindIndex(-1)
      setFindLine(null)
      return
    }
    const anchor = viewport && viewport.scrollTop > 0
      ? (findDir === 'forward' ? viewport.scrollTop : viewport.scrollTop + viewport.clientHeight)
      : undefined
    const offsets = viewport ? hits.map(h => headingOffset(viewport, h.mark)) : hits.map((_, i) => i)
    const nextIdx = initialMatchIndex(offsets, findDir, anchor)
    setFindIndex(nextIdx)
    focusDomMatch(nextIdx)
    return () => { clearHighlightsInElement(viewport) }
  }, [findOpen, findQuery, findDir, source, sourceMatches, doc?.content, focusDomMatch])

  const stepMatch = useCallback((delta: 1 | -1) => {
    if (!findOpen || !findQuery) return
    if (source) {
      const total = sourceMatches.length
      if (!total) return
      const nextIdx = stepMatchIndex(findIndex, total, findDir, delta)
      setFindIndex(nextIdx)
      const hit = sourceMatches[nextIdx]
      setFindLine(hit.line)
      setSourceFindTarget({query: findQuery, start: hit.start, end: hit.end, seq: Date.now()})
      return
    }
    const total = domHitsRef.current.length
    if (!total) return
    const nextIdx = stepMatchIndex(findIndex, total, findDir, delta)
    setFindIndex(nextIdx)
    focusDomMatch(nextIdx)
  }, [findOpen, findQuery, source, sourceMatches, findIndex, findDir, focusDomMatch])

  useEffect(() => {
    if (!findOpen || !noteFind?.step || noteFind.step.seq === lastStepSeqRef.current) return
    lastStepSeqRef.current = noteFind.step.seq
    stepMatch(noteFind.step.delta)
  }, [findOpen, noteFind?.step, stepMatch])

  useEffect(() => { if (active && session.snapshot().issues) session.check() }, [active, session, revision])
  useEffect(() => {
    if (!jump || !doc || recover) return
    setMode('source')
    setTab('document')
    if (source && tab === 'document') desk.setDiagnostic(undefined)
  }, [jump, doc, recover, source, tab, desk.setDiagnostic])

  const fresh = active && desk.created === note.path && !!doc
  useEffect(() => { if (fresh) { setMode('edit'); setTab('document'); desk.setCreated('') } }, [fresh])

  const paths = useMemo(() => ({outgoing: links.outgoing.get(note.path) || [], incoming: links.incoming.get(note.path) || []}), [links, note.path])
  const count = useMemo(() => new Set([...paths.outgoing, ...paths.incoming]).size, [paths])
  const select = useCallback((next: Tab) => { setTab(next); document.getElementById(id + next + '-tab')?.focus({preventScroll: true}) }, [id])
  const showLinks = useCallback(() => select('connections'), [select]), showDocument = useCallback(() => setTab('document'), [])
  const chip = doc ? statusChip(snapshot) : null, taskFolder = projectTaskFolder(desk.schema, note.path, note.node_type)
  function changeMode(next: NoteMode) {
    if (mode === next) return
    // WebKit 和 Chromium 都可能在点工具栏后保留选区，导致下一次单击只取消选中。
    const selection = window.getSelection()
    if (selection && docPanelRef.current?.contains(selection.anchorNode)) selection.removeAllRanges()
    setMode(next)
    setLintPanel(0)
  }

  return (
    <>
      <div className="card-tabs">
        <div className="note-tabs" role="tablist" aria-label={tr('笔记内容')}>
          {tabs.map((view) => (
            <button role="tab" id={id + view + '-tab'} key={view} aria-selected={view === tab} aria-controls={id + view} tabIndex={view === tab ? 0 : -1} onClick={() => setTab(view)}
              onKeyDown={(e) => {
                if (e.altKey || e.metaKey || e.ctrlKey || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
                e.preventDefault()
                select(tabs[e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (tabs.indexOf(view) + (e.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length])
              }}>
              {view === 'document' ? tr('正文') : view === 'properties' ? tr('属性') : <>{tr('关联')}<small title={tr('{0} 篇关联笔记', format(count))}>{format(count)}</small></>}
            </button>
          ))}
        </div>
        {doc && tab === 'document' && <div className="note-modes" role="group" aria-label={tr('正文模式')}>
          {noteModes.map(([value, label, icon]) => <button type="button" className="icon-button" key={value}
            title={tr(label)} aria-label={tr(label)} aria-pressed={mode === value}
            disabled={value !== 'read' && !!recover} onClick={() => changeMode(value)}>
            <Icon name={icon} />
          </button>)}
        </div>}
        <div className="card-meta">
          {doc && tab === 'document' && <ReceiveExcerpts path={note.path} session={session} cursor={cursor} panel={docPanelRef} />}
          {doc && tab === 'document' && !source && <NoteAnnotations active={active} path={note.path} panel={docPanelRef} />}
          {native && active && doc && tab === 'document' && source && toolbar &&
            createPortal(<TranslateSelection root={desk.root} panel={docPanelRef} />, toolbar)}
          {chip && <button className="status-chip" data-tone={chip.tone} disabled={busy || !dirty || !!conflict || !!recover} onClick={() => void session.save()} title={tr('点击立即保存')}>{chip.text}</button>}
          {!!issues?.length && <button className="status-chip" data-tone="danger" disabled={!!recover} onClick={() => { setTab('document'); setMode('source'); setLintPanel((v) => v + 1) }} title={issues.map((i) => tr('第 {0} 行 · {1}', i.line, i.message)).join('\n')}>Lint · {issues.length}</button>}
          <button type="button" className="card-entity-badge" aria-label={nodeTypeLabel(note.node_type || 'note')} title={tr('查看分类规则与生效属性')} onClick={() => desk.openSchema(note.path)}>
            <i className="note-dot" aria-hidden="true" style={{background: nodeColor(note)}} /><span>{nodeTypeLabel(note.node_type || 'note')}</span>
          </button>
          {doc && <WriterStats content={doc.content} session={session} />}
          {doc && tab === 'document' && mode !== 'read' && <TypewriterToggle compact />}
          <button className="icon-button" type="button" disabled={!doc} title={tr('专注写作')} aria-label={tr('专注写作')} onClick={() => setFocus(true)}><Icon name="expand" /></button>
          {native && doc && tab === 'document' && <TextActions key={desk.root} root={desk.root} panel={docPanelRef} />}
          <CopyPath path={note.path} />
        </div>
      </div>
      {focus && doc && <FocusWriter session={session} content={doc.content} close={() => setFocus(false)}>
        <CanvasReading groupId={groupId} session={session} current={doc} blocked={!!recover} cursor={cursor} fresh={false} visible={true}
          open={path => { setFocus(false); open(path) }} count={count} showLinks={() => { setFocus(false); showLinks() }} />
        <DraftAlerts session={session} />
      </FocusWriter>}
      <DraftAlerts session={session} />
      {findOpen && (
        <div className="note-find-bar" role="search" aria-label={tr('笔记内查找')}>
          <button
            type="button"
            className="note-find-dir"
            title={findDir === 'forward' ? tr('正向查找（点击切换为倒序 ?）') : tr('倒序查找（点击切换为正向 /）')}
            onClick={() => setFindDir(d => (d === 'forward' ? 'backward' : 'forward'))}
          >
            {findDir === 'forward' ? '/' : '?'}
          </button>
          <input
            ref={findInputRef}
            type="text"
            className="note-find-input"
            aria-label={findDir === 'forward' ? tr('当前笔记正向查找') : tr('当前笔记倒序查找')}
            placeholder={findDir === 'forward' ? tr('笔记内正向查找…') : tr('笔记内倒序查找…')}
            value={findQuery}
            autoComplete="off"
            spellCheck={false}
            onChange={e => setFindQuery(e.target.value)}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Escape') {
                e.preventDefault(); e.stopPropagation(); closeNoteFind()
              } else if (e.key === 'Enter') {
                e.preventDefault(); e.stopPropagation()
                stepMatch(e.shiftKey ? -1 : 1)
              }
            }}
          />
          {findQuery && (
            <span className="note-find-count" data-empty={findTotal === 0 || undefined} role="status">
              {findTotal > 0 ? `${findIndex + 1}/${findTotal}` : '0/0'}
              {findLine != null && <small>L{findLine}</small>}
            </span>
          )}
          <button type="button" className="icon-button note-find-btn" disabled={!findTotal} title={tr('上一个匹配 (N)')} aria-label={tr('上一个匹配')} onClick={() => stepMatch(-1)}>
            <Icon name="arrowUp" />
          </button>
          <button type="button" className="icon-button note-find-btn" disabled={!findTotal} title={tr('下一个匹配 (n)')} aria-label={tr('下一个匹配')} onClick={() => stepMatch(1)}>
            <Icon name="down" />
          </button>
          <button type="button" className="icon-button note-find-btn" title={tr('关闭查找 (Esc)')} aria-label={tr('关闭查找')} onClick={closeNoteFind}>
            <Icon name="close" />
          </button>
        </div>
      )}
      <Panel id={id + 'document'} tab="document" visible={tab === 'document'} source={source} panelRef={docPanelRef}>
        {focus ? null : !doc ? (!loadError && <p className="empty-inline" role="status">{tr('正在读取正文…')}</p>)
          : source ? <CardEditor groupId={groupId} session={session} open={open} cursor={cursor} lintPanel={lintPanel} find={sourceFindTarget} jump={jump} />
          : (
            <ActiveReader value={active ? showDocument : null}>
              <CanvasReading groupId={groupId} session={session} current={doc} blocked={!!recover || (mode === 'read' && !fresh)} open={open} cursor={cursor} fresh={fresh}
                visible={visible || findOpen} count={count} showLinks={showLinks} />
            </ActiveReader>
          )}
      </Panel>
      <Panel id={id + 'properties'} tab="properties" visible={tab === 'properties'}>
        {doc && (
          <div onKeyDown={(e) => { if (!e.nativeEvent.isComposing && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); void session.save() } }}>
            <Properties content={doc.content} entity={note.node_type} notePath={note.path} change={recover ? undefined : session.replace} />
          </div>
        )}
      </Panel>
      <Panel id={id + 'connections'} tab="connections" visible={tab === 'connections'}>
        <div className="card-links-bar">
          <div className="query-kind-tabs" role="tablist" aria-label={tr('关联视图')}>
            <button role="tab" aria-selected={linkMode === 'direct'} onClick={() => setLinkMode('direct')}>{tr('直连')}</button>
            <button role="tab" aria-selected={linkMode === 'query'} onClick={() => setLinkMode('query')}>{tr('关联查询')}</button>
          </div>
          <div className="card-links-actions">
            {taskFolder && <button className="text-button related-new" disabled={!doc || !!recover || !!conflict} onClick={() => desk.newNote('', {from: note.path}, {title: tr('新建任务'), entity: 'task', relation: 'belongs_to', reverse: true, taskFolder})}>{tr('＋ 新建任务')}</button>}
            {desk.schema.supersession_relation && <button className="text-button" disabled={!doc || !!recover || !!conflict} title={tr('新建替代版本并自动写入 {0}', desk.schema.supersession_relation)} onClick={() => desk.supersedeNote(note.path, note.node_type)}>{tr('写新版替代')}</button>}
            <button className="text-button related-new" disabled={!doc || !!recover || !!conflict} onClick={() => desk.newNote(note.path.slice(0, note.path.lastIndexOf('/') + 1), {from: note.path})}>{tr('＋ 关联新笔记')}</button>
          </div>
        </div>
        {linkMode === 'direct' ? <RelatedNotes paths={paths} cards={cards} open={open} /> : <CardRelationQuery note={note} cards={cards} revision={revision} open={open} />}
      </Panel>
    </>
  )
}

export function CardContent({active, ...props}: NoteContentProps & {active: boolean}) {
  useLanguage()
  const {prefs} = useDesk()
  return (
    <div className="card-content" data-active={active} style={{'--reading-family': prefs.family ? '"' + prefs.family + '", sans-serif' : undefined,
      '--reading-leading': prefs.leading / 100, '--writing-font': prefs.font + 'px', '--writing-width': prefs.width + 'px'} as CSSProperties}>
      <NotePanels key={props.note.path} {...props} active={active} />
    </div>
  )
}

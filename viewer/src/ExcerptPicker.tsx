import {createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject} from 'react'
import {createPortal} from 'react-dom'
import {useQuery} from '@tanstack/react-query'
import {errorText, post, readStorage, uploadAsset} from './api'
import {readNote, useDesk} from './desk'
import {collectExcerpt, destinationKey, excerptPoint, existingExcerpt, formatExcerpt, insertedLink, insertExcerpt, pdfExcerpt, undoExcerpt, type CollectionPoint, type PdfExcerpt, type Backlink, type Destination, type Excerpt, type Section} from './excerpt'
import type {CanvasDraft} from './canvasDraft'
import {isPdf, pdfPath} from './pdf'
import {fuzzyFindNotesByName} from './cardSpatial'
import {Icon} from './Icon'
import {tr} from './i18n'
import {Modal} from './Search'
import type {QueryResult} from './mygo'
import type {Board} from './WalkLayer'

type Receiver = {path:string; session:CanvasDraft; point:CollectionPoint}
interface Controls {
  canReceive: boolean
  receiver?: Receiver
  receive: (target?: Receiver) => void
  undoCollection?: () => void
  backlink?: Backlink
  follow: (link: Backlink) => void
  followed: () => void
  source?: PdfExcerpt
  preview: (source?: PdfExcerpt) => void
  target?: Destination
  busy: boolean
  configure: () => void
  capture: (excerpt: Excerpt, choose: boolean, clear: () => void) => void
}
const Excerpts = createContext<Controls | null>(null)
export const useExcerpts = () => useContext(Excerpts)
type Request = {scope: string; excerpt?: Excerpt; clear?: () => void}
const basename = (path: string) => path.split('/').at(-1)!.replace(/\.md$/i, '')

export function ReceiveExcerpts({path, session, cursor, panel}: {
  path:string; session:CanvasDraft; cursor:RefObject<number>; panel:RefObject<HTMLElement | null>
}) {
  const controls = useExcerpts()
  if (!controls?.canReceive) return null
  const {doc, recover, conflict, uploads, error} = session.snapshot()
  const here = controls.receiver?.path === path ? controls.receiver : undefined
  const label = here ? tr('停止连续摘录') : tr('从 PDF 连续摘录到此处')
  const disabled = !doc || !!recover || !!conflict || !!uploads || !!error || controls.busy
  const place = (button: HTMLButtonElement) => {
    const pos = panel.current?.querySelector('.cm-editor') ? cursor.current : undefined
    button.focus({preventScroll:true})
    controls.receive({path, session, point:excerptPoint(doc!.content, pos)})
  }
  return <>
    <button type="button" className="icon-button excerpt-receive" aria-label={label} aria-pressed={!!here}
      title={here ? tr('第 {0} 行后 · 点击停止连续摘录',here.point.line) : label + ' · ' + tr('在编辑模式下点击正文或空行，再开启连续摘录。未放置光标时追加到末尾。')}
      disabled={!here && disabled} onMouseDown={e => e.preventDefault()}
      onClick={e => here ? controls.receive() : place(e.currentTarget)}><Icon name="quote" /></button>
    {here && <button type="button" className="icon-button" aria-label={tr('移动摘录位置')} disabled={disabled}
      title={tr('将摘录位置移到光标处，未放置光标时移到末尾')}
      onMouseDown={e => e.preventDefault()} onClick={e => place(e.currentTarget)}><Icon name="cursor" /></button>}
  </>
}

export function ExcerptProvider({board, children}: {board: Board; children: ReactNode}) {
  const {root, groupId, drafts, prefs, setIssue: boardError} = useDesk()
  const scope = destinationKey(root, groupId)
  const [backlink, setBacklink] = useState<Backlink>()
  const [source, preview] = useState<PdfExcerpt>()
  useEffect(() => {
    preview(undefined)
    setBacklink(undefined)
    let timer = 0
    function select() {
      clearTimeout(timer)
      const selection = window.getSelection()
      const range = selection?.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : undefined
      const node = range?.startContainer
      const block = (node instanceof Element ? node : node?.parentElement)?.closest('.inline-block blockquote')
      if (!block || !range) {
        preview(prev => prev?.selection ? undefined : prev)
        return
      }
      timer = window.setTimeout(() => preview(pdfExcerpt(block, range)), 120)
    }
    document.addEventListener('selectionchange', select)
    return () => { clearTimeout(timer); document.removeEventListener('selectionchange', select) }
  }, [scope])
  const [request, setRequest] = useState<Request>()
  const [busy, setBusy] = useState(false)
  const writing = useRef(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState<{scope: string; path: string; collected?: boolean; link?: Backlink; duplicate?: {link: Backlink; excerpt: Excerpt}}>()
  useEffect(() => { setRequest(undefined); setNotice(undefined) }, [scope])
  const [saved, setSaved] = useState(() => ({scope, value: readStorage<Destination | null>(scope, null)}))
  if (saved.scope !== scope) setSaved({scope, value: readStorage<Destination | null>(scope, null)})
  const preference = saved.value
  const opened = useMemo(() => new Set(board.walk.items.map(c => c.path).filter(p => /\.md$/i.test(p) && board.cards.has(p))), [board.walk.items, board.cards])
  const current = useRef({opened, scope})
  current.current = {opened, scope}
  const target = preference && opened.has(preference.path) ? preference : undefined
  const [pinned, setPinned] = useState<Receiver & {scope:string}>()
  const canReceive = board.walk.visible.some(c => isPdf(c.path))
  const receiver = canReceive && pinned?.scope === scope && opened.has(pinned.path) &&
    board.walk.visible.some(c => c.path === pinned.path) ? pinned : undefined
  useEffect(() => {
    if (pinned && !receiver) {
      setPinned(undefined)
      setNotice(prev => prev?.duplicate ? undefined : prev)
    }
  }, [pinned, receiver])
  function receive(next?: Receiver) {
    setNotice(undefined)
    setPinned(next && {...next, scope})
  }
  function collectionDraft({session, point}: Receiver) {
    const state = session.snapshot()
    if (state.doc?.content !== point.content || state.recover || state.conflict || state.error || state.uploads) {
      receive()
      boardError(tr('目标笔记已变化，连续摘录已停止。请重新指定位置。'))
      return
    }
    return state.doc
  }
  function replaceCollection({session, path}: Receiver, next: CollectionPoint) {
    session.replace(next.content)
    receive({session, path, point:next})
  }
  const activeReceiver = useRef(receiver)
  activeReceiver.current = receiver
  function saveImage(image: string) {
    return uploadAsset(root, prefs.folder, 'crop.png', image.slice(image.indexOf(',') + 1))
  }
  async function appendCollection(dest: Receiver, excerpt: Excerpt, allowDuplicate = false) {
    if (writing.current) return false
    const doc = collectionDraft(dest)
    if (!doc) return false
    const link = !allowDuplicate && existingExcerpt(doc, excerpt)
    if (link) {
      setNotice({scope, path:dest.path, duplicate:{link, excerpt}})
    } else try {
      let imagePath: string | undefined
      if (excerpt.image) {
        writing.current = true
        setBusy(true)
        imagePath = await saveImage(excerpt.image)
        if (activeReceiver.current !== dest || !collectionDraft(dest)) return false
      }
      const text = formatExcerpt(excerpt, false, imagePath)
      const next = collectExcerpt(dest.point, text)
      replaceCollection(dest, next)
      setNotice({scope, path:dest.path, collected:true, link:insertedLink(dest.path, excerpt, text, next.line)})
    } catch (e) { boardError(errorText(e)); return false }
    finally { if (excerpt.image) { writing.current = false; setBusy(false) } }
    return true
  }
  const undoCollection = receiver?.point.previous ? () => {
    const next = undoExcerpt(receiver.point)
    if (next && collectionDraft(receiver)) replaceCollection(receiver, next)
  } : undefined
  const active = request?.scope === scope ? request : undefined
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => setNotice(undefined), notice.duplicate ? 8000 : 4200)
    return () => clearTimeout(timer)
  }, [notice])

  function remember(next?: Destination) {
    try {
      if (next) localStorage.setItem(scope, JSON.stringify(next))
      else localStorage.removeItem(scope)
      setSaved({scope, value: next ?? null})
    } catch (e) { boardError(errorText(e)) }
  }
  function show(req: Request) {
    setError(''); setNotice(undefined); setRequest(req)
  }
  async function submit(req: Request, dest: Destination, pin: boolean, section?: Section) {
    if (writing.current) return
    writing.current = true
    setBusy(true); setError(''); setNotice(undefined)
    try {
      const {path, plain} = dest
      const excerpt = req.excerpt
      const check = () => {
        if (scope !== current.current.scope || !current.current.opened.has(path) || path === excerpt?.path)
          throw Error(tr('请重新选择当前工作组中打开的笔记'))
      }
      check()
      if (excerpt) {
        const imagePath = excerpt.image ? await saveImage(excerpt.image) : undefined
        check()
        const text = formatExcerpt(excerpt, plain, imagePath)
        let link: Backlink | undefined
        await drafts.insertExcerpt(path, doc => {
          check()
          const next = insertExcerpt(doc, text, section)
          if (!plain || excerpt.mark.area) link = insertedLink(path, excerpt, text, next.line)
          return next.content
        })
        setNotice({scope, path, link})
      }
      setRequest(undefined)
      if (pin) remember(dest)
    } catch (e) { setRequest(req); setError(errorText(e)); return }
    finally { writing.current = false; setBusy(false) }
    if (scope === current.current.scope) req.clear?.()
  }
  function reveal(path: string) {
    const card = board.walk.visible.find(c => c.path === path)
    const v = board.walk.viewportCenter.current
    if (!card || Math.abs(card.x + card.w / 2 - v.x) + card.w / 2 > v.width / 2 ||
        Math.abs(card.y + card.h / 2 - v.y) + card.h / 2 > v.height / 2)
      board.walk.locate(path)
  }
  // A note selection can still preview the source when only a second view is open.
  const sourceCard = source && (board.walk.visible.find(c => c.path === source.path)
    ?? (source.selection && board.walk.visible.find(c => pdfPath(c.path) === source.path)))
  const controls: Controls = {
    canReceive, receiver, receive, undoCollection,
    backlink, followed: () => setBacklink(undefined),
    follow: link => {
      preview(undefined)
      setBacklink(link)
      board.walk.open(link.path, link.pdf)
      reveal(link.path)
    },
    source: source && sourceCard ? (sourceCard.path === source.path ? source : {...source,path:sourceCard.path}) : undefined,
    preview: next => {
      preview(next)
      if (next) reveal(next.path)
    },
    target, busy, configure: () => show({scope}),
    capture: (excerpt, choose, clear) => {
      if (!choose && receiver && excerpt.mark.page) {
        void appendCollection(receiver, excerpt).then(ok => { if (ok) clear() })
        return
      }
      const req = {scope, excerpt, clear}
      if (!choose && target && target.path !== excerpt.path) void submit(req, target, false)
      else show(req)
    },
  }
  const duplicate = notice?.duplicate
  return <Excerpts value={controls}>
    {children}
    {active && createPortal(<Picker board={board} opened={opened} preference={preference} request={active}
      busy={busy} error={error} close={() => { if (!writing.current) setRequest(undefined) }}
      forget={() => { remember(); setRequest(undefined) }}
      submit={(dest, pin, section) => void submit(active, dest, pin, section)} />, document.body)}
    {notice?.scope === scope && (!duplicate || receiver) && createPortal(<div className="excerpt-notice" role="status">
      <span>{duplicate ? tr('「{0}」中已有这条摘录', basename(notice.path)) : tr('已追加到 {0}', basename(notice.path))}</span>
      {notice.collected && undoCollection && <button className="text-button" onClick={undoCollection}
        title={tr('撤销上次摘录')}>{tr('撤销')}</button>}
      {duplicate && receiver ? <>
        <button className="text-button" onClick={() => { controls.follow(duplicate.link); setNotice(undefined) }}>{tr('定位已有摘录')}</button>
        <button className="text-button" onClick={() => appendCollection(receiver, duplicate.excerpt, true)}>{tr('仍然追加')}</button>
      </> : <button className="text-button" onClick={() => {
        if (notice.link) controls.follow(notice.link)
        else board.walk.locate(notice.path)
        setNotice(undefined)
      }}>{tr('查看笔记')}</button>}
    </div>, document.body)}
  </Excerpts>
}

function Picker({board, opened, preference, request: {excerpt}, busy, error, close, forget, submit}: {
  board: Board; opened: Set<string>; preference: Destination | null; request: Request
  busy: boolean; error: string; close: () => void; forget: () => void
  submit: (dest: Destination, pin: boolean, section?: Section) => void
}) {
  const {root, nodes} = useDesk()
  const [search, setSearch] = useState('')
  const [debounced, setDebounced] = useState('')
  const [path, setPath] = useState(preference && opened.has(preference.path) && preference.path !== excerpt?.path ? preference.path : '')
  const [plain, setPlain] = useState(preference?.plain ?? false)
  const [pin, setPin] = useState(true)
  const [section, setSection] = useState<Section>()
  const valid = opened.has(path) && path !== excerpt?.path
  const q = search.trim()
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(q), 180)
    return () => clearTimeout(timer)
  }, [q])
  const matches = useQuery({
    queryKey: ['excerpt-search', root, debounced],
    queryFn: ({signal}) => post<QueryResult>('query', {q: debounced, mode: 'grep', limit: 24}, signal),
    enabled: !!debounced && q === debounced, retry: false,
  })
  const target = useQuery({
    queryKey: ['excerpt-sections', root, path], queryFn: ({signal}) => readNote(path, signal),
    enabled: !!excerpt && valid, retry: false, gcTime: 0,
  })
  const results = useMemo(() => {
    const candidates = nodes.filter(n => n.path !== excerpt?.path && /\.md$/i.test(n.path) && (q || opened.has(n.path)))
    const names = fuzzyFindNotesByName(candidates, q, opened, q ? 24 : candidates.length).map(m => m.node.path)
    const content = q && q === debounced ? (matches.data?.items ?? []).map(m => m.path) : []
    return Array.from(new Set([...names, ...content])).filter(p => p !== excerpt?.path && /\.md$/i.test(p))
      .sort((a, b) => Number(opened.has(b)) - Number(opened.has(a)))
  }, [nodes, excerpt, opened, q, debounced, matches.data])
  const title = excerpt ? tr('追加到笔记') : tr('设置摘录目标')
  const headings = target.data?.headings ?? []
  const changeSearch = (value: string) => { setSearch(value); setPath(''); setSection(undefined) }
  return <Modal title={title} close={close} className="excerpt-picker">
    <div className="modal-head"><h2>{title}</h2><button className="icon-button" disabled={busy} aria-label={tr('关闭')} onClick={close}><Icon name="close" /></button></div>
    <fieldset disabled={busy}>
      {excerpt && <blockquote>{excerpt.image && <img src={excerpt.image} alt={tr('框选区域')} style={{maxWidth:'100%', maxHeight:160, display:'block'}} />}{formatExcerpt(excerpt, plain)}</blockquote>}
      <div className="excerpt-search">
        <input autoFocus type="search" aria-label={tr('搜索目标笔记')} placeholder={tr('搜索标题、路径或正文')} value={search}
          onChange={e => changeSearch(e.currentTarget.value)} />
        {excerpt && <button className="text-button" onClick={() => changeSearch(excerpt.mark.quote.trim().split(/\r?\n/)[0].slice(0, 80))}>{tr('查找选文')}</button>}
      </div>
      <small>{q ? tr('搜索全库，优先显示本组笔记') : tr('当前工作组已打开的笔记')}</small>
      {preference && !opened.has(preference.path) && <p>{tr('原目标已关闭 · {0}', preference.path)}</p>}
      <div className="excerpt-list">
        {results.map(p => <button key={p} type="button" aria-pressed={p === path} onClick={() => {
          if (!opened.has(p)) board.walk.open(p)
          setPath(p); setSection(undefined)
        }}>
          <span><strong>{board.cards.get(p)?.title || basename(p)}</strong><small>{p}</small></span>
          {!opened.has(p) ? <small>{tr('打开并选择')}</small> : path === p && <Icon name="check" />}
        </button>)}
        {!results.length && <p>{q ? tr('没有匹配的笔记') : tr('请先打开另一篇笔记，或在上方搜索')}</p>}
      </div>
      {matches.error && q === debounced && <p role="alert">{errorText(matches.error)}</p>}
      {excerpt && valid && <label>{tr('写入位置')}
        <select value={section?.line ?? 0} onChange={e => {
          const line = Number(e.currentTarget.value)
          setSection(line ? {line, hash: target.data!.content_hash} : undefined)
        }}>
          <option value={0}>{tr('笔记末尾')}</option>
          {headings.map(h => <option key={h.line} value={h.line}>{'#'.repeat(h.level)} {h.text}</option>)}
        </select>
      </label>}
      {!excerpt?.mark.area && <label><input type="checkbox" checked={!plain} onChange={e => setPlain(!e.currentTarget.checked)} />{tr('使用引用块并附上来源链接')}</label>}
      {excerpt && <label><input type="checkbox" checked={pin} onChange={e => setPin(e.currentTarget.checked)} />{tr('记住此目标，下次直接追加到笔记末尾')}</label>}
    </fieldset>
    {error && <p role="alert">{error}</p>}
    {target.error && valid && <p role="alert">{errorText(target.error)}</p>}
    <div className="modal-actions">
      {preference && <button className="text-button" disabled={busy} onClick={forget}>{tr('清除默认目标')}</button>}
      <button className="plain-button" disabled={busy} onClick={close}>{tr('取消')}</button>
      <button className="primary-button" disabled={!valid || busy || (!!excerpt && !target.data)}
        onClick={() => submit({path, plain}, !excerpt || pin, section)}>{excerpt ? section ? tr('追加到小节') : tr('追加到末尾') : tr('设为默认目标')}</button>
    </div>
  </Modal>
}

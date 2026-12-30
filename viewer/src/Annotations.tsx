import {createContext, useContext, useEffect, useEffectEvent, useRef, useState, type RefObject} from 'react'
import {createPortal} from 'react-dom'
import {useQuery, useQueryClient, type QueryClient} from '@tanstack/react-query'
import {annotations, errorText, native} from './api'
import {SelectionBubble, TranslateSelection} from './AuxiliaryModel'
import {colorLabel, colors, knowledgeBody, location, markColor, outdated, sortMarks, type MarkColor} from './annotationModel'
import {useExcerpts} from './ExcerptPicker'
import {useDesk} from './desk'
import {selectedCodeBlock, selectionToolbarTops} from './writingViewport'
import {tr} from './i18n'
import {Icon} from './Icon'
import type {AgentController} from './useAgentCards'
import type {Annotation, AnnotationSet} from './mygo'

const none: Annotation[] = []
export type Capture = 'highlight' | 'note' | 'terminal' | 'append' | 'choose' | 'translate'
export type MarkTarget = {group: string; path: string; id: string}
export const MarkToolbar = createContext<HTMLSpanElement | null>(null)
// Tabbed readers place the controls by the document. Canvas readers share one toolbar.
export const InlineToolbar = createContext<((node: HTMLSpanElement | null) => void) | null>(null)
export function InlineMarkTools({active}: {active: boolean}) {
  const host = useContext(InlineToolbar)
  return active && host ? <span className="tw-tools" ref={host}/> : null
}

export const MarkRequest = createContext<{
  target?: MarkTarget; open?: (path: string) => void; select?: (target: MarkTarget) => void; done: () => void
  ask?: AgentController['askAboutMarks']; shareNote?: AgentController['shareNote']
}>({done: () => {}})

export const markQuery = (root: string, path: string) => ({
  queryKey: ['annotations', root, path],
  queryFn: ({signal}: {signal: AbortSignal}) => annotations(root, {path}, signal),
  refetchOnMount: 'always' as const,
})
export async function writeMarks(client: QueryClient, root: string, data: AnnotationSet, items: Annotation[]) {
  const {path} = data
  const result = await annotations(root, {path, expected_hash: data.hash, items: sortMarks(items)})
  client.setQueryData(markQuery(root, path).queryKey, result)
  return result
}

export async function updateMark(client: QueryClient, root: string, path: string, id: string, change: (m: Annotation) => Annotation) {
  const data = await annotations(root, {path})
  const m = data.items.find(item => item.id === id)
  if (!m) throw Error(tr('标注已删除，请先恢复'))
  await writeMarks(client, root, data, data.items.map(item => item === m ? {...change(m), updated_at: Date.now()} : item))
}

const preference = 'wuwei.mark.color'
function lastColor() {
  const color = localStorage.getItem(preference)
  return colors.find(c => c === color) ?? 'yellow'
}

export function useAnnotations(path: string, clearSelection: () => void) {
  const {root} = useDesk()
  const excerpts = useExcerpts()
  const {ask, shareNote} = useContext(MarkRequest)
  const client = useQueryClient()
  const {data, error} = useQuery(markQuery(root, path))
  useEffect(() => {
    if (data?.items.length || data?.trash?.length) localStorage.setItem('wuwei.mark.path.' + JSON.stringify([root, path]), '1')
  }, [root, path, data])
  const [draft, setDraft] = useState<Annotation>()
  const [selection, setSelection] = useState<Annotation>()
  const [listing, setListing] = useState(false)
  const [issue, setIssue] = useState('')
  const [saving, setSaving] = useState(false)
  const [deleted, setDeleted] = useState<string[]>([])
  const [binding, setBinding] = useState<Annotation>()
  const [bin, setBin] = useState(false)
  const trash = data?.trash ?? none
  const [flash, setFlash] = useState('')
  const marks = data?.items ?? none
  const editing = useRef<AnnotationSet | undefined>(undefined)
  const stale = (m: Annotation) => outdated(m, data?.source_hash)
  useEffect(() => {
    if (!flash) return
    const id = window.setTimeout(() => setFlash(''), 1100)
    return () => window.clearTimeout(id)
  }, [flash])

  function cancel() { setDraft(undefined); editing.current = undefined }
  async function save(mark: Annotation, remove = false, undo = false) {
    const base = editing.current ?? data!
    const items = base.items.filter(m => m.id !== mark.id)
    if (!remove) items.push({...mark, deleted_at: undefined, updated_at: Date.now()})
    setSaving(true)
    try {
      await writeMarks(client, root, base, items)
      if (remove) setDeleted(prev => [...prev, mark.id])
      if (undo || mark.deleted_at) setDeleted(prev => prev.filter(id => id !== mark.id))
      setBinding(undefined)
      setBin(false)
      clearSelection()
      cancel()
      setIssue('')
    } catch (e) {
      setIssue(tr('无法保存标注 · {0}', errorText(e)))
    } finally { setSaving(false) }
  }

  function explain(m: Annotation) {
    const prompt = m.note ? tr('请回答这条批注中的问题，并结合原文说明依据。') : tr('请结合上下文解释这段选文，并举例说明。')
    const source = [path, location(m), m.quote, m.note, m.context].filter(Boolean).join('\n')
    const history = (m.replies ?? []).map(r => r.question + '\n' + r.answer).join('\n')
    ask?.(history ? tr('请结合之前的讨论继续解释。') : prompt, path, [source, history].filter(Boolean).join('\n'),
      marks.some(item => item.id === m.id) ? m.id : undefined)
  }

  function begin(anchor: Omit<Annotation, 'id' | 'note'>, action: Capture, image?: string) {
    const mark = {...anchor, id: crypto.randomUUID?.() ?? Date.now().toString(36), note: '',
      source_hash: data?.source_hash, created_at: Date.now(), color: lastColor()}
    setListing(false)
    setIssue('')
    if (binding) {
      if (binding !== data?.items.find(m => m.id === binding.id)) { setBinding(undefined); setIssue(tr('标注已更改，请重新定位')); return }
      if (!anchor.quote) { setIssue(tr('请重新选择原文')); return }
      editing.current = data
      setDraft({...binding, ...anchor, page: anchor.page, line: anchor.line, offset: anchor.offset, area: anchor.area,
        lines: anchor.lines, context: anchor.context, source_hash: data?.source_hash})
      setBinding(undefined)
    } else if (action === 'append' || action === 'choose') {
      excerpts?.capture({path, mark, image}, action === 'choose', clearSelection)
    } else if (action === 'translate') setSelection(mark)
    else if (action === 'terminal') shareNote?.(path, anchor)
    else if (action === 'note') { editing.current = data; setDraft(mark) }
    else void save(mark)
  }

  function edit(mark: Annotation) {
    if (!draft && !saving && data) { editing.current = data; setIssue(''); setDraft(mark) }
  }
  const last = trash.find(m => m.id === deleted.at(-1))
  const appendResult = excerpts && selection ? (label: string, text: string) => {
    excerpts.capture({path, mark: selection, result: {label, text}}, true, () => {
      setSelection(undefined)
      clearSelection()
    })
  } : undefined
  return {root, selection, setSelection, appendResult, path, excerpts, loaded: !!data, binding, setBinding, trash, bin, setBin, sourceHash: data?.source_hash, marks, draft, listing, issue: error ? tr('无法读取标注 · {0}', errorText(error)) : issue,
    saving, disabled: !data || saving || !!draft, stale, flash, setFlash, ask, explain, shareNote,
    undo: last && !marks.some(m => m.id === last.id) ? () => save(last, false, true) : undefined,
    save, begin, edit, setIssue, setListing, cancel}
}

type State = ReturnType<typeof useAnnotations>
function Palette({value, choose}: {value: string; choose: (color: MarkColor) => void}) {
  const names = [tr('黄色高亮'), tr('橙色高亮'), tr('绿色高亮'), tr('蓝色高亮')]
  return <div className="mark-colors">{colors.map((c, i) =>
    <button key={c} type="button" data-color={c} aria-pressed={value === c} title={names[i] + ' · ' + colorLabel(i)} aria-label={names[i]}
      onClick={() => { localStorage.setItem(preference, c); choose(c) }} />)}</div>
}

export function MarkButtons({state, active, selected, frame, pdf, panel, capture}: {
  panel?: RefObject<HTMLDivElement | null>
  state: State; active: boolean; selected: boolean; frame?: Window; pdf?: boolean; capture: (action: Capture) => void
}) {
  const toolbar = useContext(MarkToolbar)
  const enabled = active && !!toolbar
  const collecting = pdf && !!state.excerpts?.receiver
  const undoAction = collecting ? state.excerpts?.undoCollection : state.undo
  const undoLabel = collecting ? tr('撤销上次摘录') : tr('撤销删除标注')
  const [point, setPoint] = useState<{x: number; y: number; code: boolean}>()
  const hide = useEffectEvent(() => { if (point) setPoint(undefined) })
  const shortcut = useEffectEvent((e: KeyboardEvent) => {
    if (e.defaultPrevented || e.isComposing || e.repeat || state.disabled || document.querySelector('dialog[open]')) return
    if (e.target instanceof Element && e.target.closest('input,textarea,select,[contenteditable],.herdr-screen')) return
    const undo = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === 'KeyZ' &&
      (!collecting || e.currentTarget === frame) && undoAction
    const alt = e.altKey && !e.shiftKey && !e.metaKey && !e.ctrlKey
    const action = alt && selected && e.code === 'KeyQ' && state.excerpts && !state.binding ? 'append'
      : alt && selected && e.code === 'KeyH' ? 'highlight' : alt && (selected || pdf) && e.code === 'KeyM' ? 'note' : undefined
    if (!action && !undo) return
    e.preventDefault()
    e.stopImmediatePropagation()
    if (undo) void undo()
    else if (action) capture(action)
  })
  useEffect(() => {
    if (!enabled) { setPoint(undefined); return }
    const ctl = new AbortController()
    const options = {capture: true, signal: ctl.signal}
    window.addEventListener('keydown', shortcut, options)
    frame?.addEventListener('keydown', shortcut, options)
    window.addEventListener('resize', hide, options)
    window.addEventListener('scroll', hide, options)
    const host = frame ?? window
    host.addEventListener('wheel', hide, {...options, passive:true})
    host.addEventListener('pointerdown', e => {
      if (!(e.target instanceof Element && e.target.closest('.mark-float'))) hide()
    }, options)
    host.addEventListener('pointerup', (e: PointerEvent) => {
      if (e.button !== 0 || (pdf && !frame) || e.target instanceof Element && !e.target.closest('.reading')) return
      const el = frame?.frameElement
      const rect = el?.getBoundingClientRect()
      const x = rect && el ? rect.left + e.clientX * rect.width / el.clientWidth : e.clientX
      const y = rect && el ? rect.top + e.clientY * rect.height / el.clientHeight : e.clientY
      const selection = !pdf && window.getSelection()
      const range = selection && selection.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : undefined
      const top = range
        ? selectionToolbarTops(range.getBoundingClientRect(), innerHeight).excerpt
        : y > 94 ? y - (innerWidth < 480 ? 78 : 54) : y + 20
      setPoint({x: Math.max(Math.min(164, innerWidth / 2), Math.min(innerWidth - 164, x)), y: top, code: !!range && !!selectedCodeBlock(range)})
    }, options)
    return () => ctl.abort()
  }, [enabled, frame, pdf])
  const selection = state.selection
  useEffect(() => {
    if (!active && selection) state.setSelection(undefined)
  }, [active,selection,state.setSelection])
  const dest = (pdf && state.excerpts?.receiver?.path) || state.excerpts?.target?.path
  const quick = dest && dest !== state.path ? dest : ''
  const citeTitle = (quick ? tr('追加到 {0}', quick) : tr('追加到笔记')) + ' (Alt+Q)'
  function cite(choose: boolean) {
    setPoint(undefined)
    capture(choose ? 'choose' : 'append')
  }
  const highlight = tr('选中文字后高亮') + ' (Alt+H)'
  const comment = (pdf && !selected ? tr('批注当前页') : tr('批注所选文字')) + ' (Alt+M)'
  return <>
    {active && selection && createPortal(<SelectionBubble root={state.root} frame={frame}
      key={selection.id} source={selection.quote}
      close={() => state.setSelection(undefined)} append={state.appendResult}
      annotate={note => {
        state.edit({...selection, note})
        state.setSelection(undefined)
      }} />, document.body)}
    {enabled && createPortal(<>
      <i />
      <button className="mark-highlight" title={highlight} aria-label={tr('高亮')} disabled={!selected || state.disabled}
        onMouseDown={e => e.preventDefault()} onClick={() => capture('highlight')}><Icon name="highlight" /></button>
      <button title={comment} aria-label={tr('添加批注')} disabled={(!pdf && !selected) || state.disabled}
        onMouseDown={e => e.preventDefault()} onClick={() => capture('note')}><Icon name="edit" /></button>
      {state.excerpts && <button title={selected ? citeTitle : tr('设置摘录目标')} aria-label={selected ? tr('追加到笔记') : tr('设置摘录目标')}
        disabled={state.disabled || state.excerpts.busy || !!state.binding} onMouseDown={e => e.preventDefault()}
        onClick={() => selected ? cite(false) : state.excerpts?.configure()}><Icon name="quote" /></button>}
      {native && <TranslateSelection root={state.root} panel={panel} selected={selected && !state.binding && !state.draft}
        open={!!selection} toggle={() => {
          setPoint(undefined)
          if (selection) state.setSelection(undefined)
          else capture('translate')
        }} />}
      {undoAction && <button title={undoLabel + (navigator.platform.startsWith('Mac') ? ' (⌘Z)' : ' (Ctrl+Z)')}
        aria-label={undoLabel} disabled={state.disabled} onClick={() => void undoAction()}><Icon name="undo" /></button>}
    </>, toolbar)}
    {enabled && !selection && selected && point && !state.disabled && !state.listing && (!collecting || state.binding) &&
      (state.binding || state.shareNote || (state.excerpts && !point.code)) && createPortal(
      <div className="mark-float" style={{left: point.x, top: point.y}} onPointerDown={e => e.stopPropagation()} onMouseDown={e => e.preventDefault()}>
        {state.binding ? <button className="text-button" onClick={() => capture('note')}>{tr('绑定到这里')}</button> : <>
        {state.excerpts && !point.code && <div className="excerpt-split">
          <button className="text-button" disabled={state.excerpts.busy} title={citeTitle} onClick={() => cite(false)}>
            {quick ? tr('追加到 {0}', quick.split('/').at(-1)!.replace(/\.md$/i, '')) : tr('追加到笔记')}
          </button>
          {quick && <button className="icon-button" title={tr('选择其他笔记')} aria-label={tr('选择其他笔记')}
            disabled={state.excerpts.busy} onClick={() => cite(true)}><Icon name="down" /></button>}
        </div>}
        {state.shareNote && <button className="text-button" onClick={() => { setPoint(undefined); capture('terminal') }}>{tr('填入终端')}</button>}
        </>}
      </div>, document.body)}
    <button className="icon-button" title={tr('高亮与批注')} aria-label={tr('高亮与批注')} aria-expanded={state.listing} disabled={state.disabled}
      onClick={() => { state.setListing(!state.listing); state.setBin(false) }}><Icon name="menu" /></button>
  </>
}

export function MarkPanel({state, jump, pdf, active, ready = true, position, visible, search}: {
  position?: (mark: Annotation) => number; visible?: (mark: Annotation) => boolean; search?: (text: string) => void; state: State; jump: (mark: Annotation) => void; pdf?: boolean; active: boolean; ready?: boolean}) {
  const {listing, setListing, marks, issue, draft, save, cancel, edit} = state
  const {target, done, open} = useContext(MarkRequest)
  const desk = useDesk()
  const client = useQueryClient()
  const [side, setSide] = useState(false)
  const [compare, setCompare] = useState(false)
  const list = state.bin ? [...state.trash].reverse() : marks
  function knowledge(m: Annotation) {
    desk.saveAINote({title: tr('转为知识笔记'), body: knowledgeBody(state.path, m),
      suggestedPath: tr('阅读笔记 {0}.md', m.id.slice(0, 8)),
      onSaved: path => void updateMark(client, desk.root, state.path, m.id, item => ({...item, knowledge: path}))
        .catch(e => desk.setIssue(errorText(e)))})
  }
  function locate(m: Annotation) {
    setListing(false)
    if (state.stale(m)) { state.setIssue(tr('PDF 版本已变化')); return }
    state.setIssue('')
    state.setFlash(m.id)
    jump(m)
  }
  useEffect(() => {
    if (!active || !ready || target?.path !== state.path) return
    const mark = marks.find(m => m.id === target.id)
    if (mark) { locate(mark); done() }
    else if (state.loaded) { state.setIssue(tr('找不到标注，请检查回收站')); done() }
  }, [target, active, ready, marks, state.loaded])
  return <>
    {state.binding && <div className="mark-issue">{tr('请重新选择原文')}
      <button className="text-button" onClick={() => { state.setBinding(undefined); search?.('') }}>{tr('取消')}</button></div>}
    {marks.length > 0 && position && <div className="mark-rail">{marks.filter(m => !state.stale(m)).map(m =>
      <button key={m.id} data-color={markColor(m)} title={location(m) + ' · ' + (m.note || m.quote)}
        style={{top: Math.min(99, Math.max(0, position(m) * 100)) + '%'}} onClick={() => locate(m)} />)}</div>}
    {side && !listing && !draft && <aside className="mark-margin" data-compare={compare}>
      <header>{tr('页边批注')}
        <button className="text-button" aria-pressed={compare} onClick={() => setCompare(!compare)}>{tr('对照阅读')}</button>
        <button className="icon-button" aria-label={tr('关闭')} onClick={() => setSide(false)}><Icon name="close" /></button></header>
      {marks.filter(m => !state.stale(m) && (m.note || m.replies?.length) && (!visible || visible(m))).map(m =>
        <button key={m.id} data-color={markColor(m)} onClick={() => edit(m)}><small>{location(m)}</small>
          {compare && m.quote && m.note && <span dir="auto">{m.quote}</span>}
          <bdi>{m.note || m.quote}</bdi>
          {m.replies?.length ? <span>{m.replies.at(-1)?.answer}</span> : null}</button>)}
    </aside>}
    {issue && <div className="mark-issue" role="alert">{issue}<button className="icon-button" aria-label={tr('关闭')} onClick={() => state.setIssue('')}><Icon name="close" /></button></div>}
    {listing && !draft && <section className="mark-panel" onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setListing(false) } }}>
      <header>{tr('高亮与批注')} · {marks.length}<button className="icon-button" aria-label={tr('关闭')} onClick={() => setListing(false)}><Icon name="close" /></button></header>
      <div className="mark-options">
        <button className="text-button" onClick={() => { setSide(!side); setListing(false) }}>{side ? tr('隐藏页边批注') : tr('页边批注')}</button>
        <button className="text-button" aria-pressed={state.bin} onClick={() => state.setBin(!state.bin)}>{state.bin ? tr('返回标注') : tr('回收站')} · {state.trash.length}</button>
      </div>
      {state.bin && !list.length && <p>{tr('回收站为空')}</p>}
      {!state.bin && !marks.length && <p>{pdf ? tr('选中文字后点击高亮或批注，也可以直接批注当前页。') : tr('选中笔记正文后，点击高亮或批注。')}</p>}
      {list.map(m => <div key={m.id} className="mark-row">
        <button disabled={state.bin} onClick={() => locate(m)}>
          <small data-color={markColor(m)}>{location(m)} {state.stale(m) && tr('PDF 版本已变化')}</small>
          {m.quote && <span>{m.quote}</span>}
          {m.note && <strong>{m.note}</strong>}
        </button>
        {state.bin ? <button className="text-button" disabled={state.saving} onClick={() => void save(m)}>{tr('恢复')}</button> : <>
        {state.ask && <button className="text-button" onClick={() => state.explain(m)}>{tr('问 AI')}</button>}
        <button className="icon-button" title={tr('编辑标注')} aria-label={tr('编辑标注')} onClick={() => edit(m)}><Icon name="edit" /></button>
        </>}
      </div>)}
    </section>}
    {draft && <MarkEditor mark={draft} existing={marks.some(m => m.id === draft.id)} saving={state.saving} save={save} cancel={cancel}
      knowledge={() => { cancel(); setListing(false); if (draft.knowledge) open?.(draft.knowledge); else knowledge(draft) }}
      bind={() => { cancel(); setListing(false); setSide(false); state.setBinding(draft); if (state.stale(draft) && draft.quote && !draft.area) search?.(draft.quote) }}
      ask={state.ask ? () => { cancel(); setListing(false); state.explain(draft) } : undefined} />}
  </>
}

function MarkEditor({mark, existing, saving, save, cancel, knowledge, bind, ask}: {
  knowledge: () => void; bind: () => void; ask?: () => void
  mark: Annotation; existing: boolean; saving: boolean; save: (mark: Annotation, remove?: boolean) => void; cancel: () => void
}) {
  const [note, setNote] = useState(mark.note)
  const [color, setColor] = useState(markColor(mark))
  const valid = !!(note.trim() || mark.quote)
  const changed = saving || note !== mark.note || color !== markColor(mark)
  const submit = () => save({...mark, color, note: note.trim(), resolved: !!note.trim() && mark.resolved})
  return <section className="mark-panel" onKeyDown={e => {
    e.stopPropagation()
    if (saving || e.nativeEvent.isComposing) return
    if (e.key === 'Escape') cancel()
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && valid) submit()
    if (e.key === 'Delete' && e.altKey && existing) { e.preventDefault(); save(mark, true) }
  }}>
    <header>{existing ? tr('编辑标注') : tr('添加批注')} · {location(mark)}
      {mark.quote && <Palette value={color} choose={setColor} />}
    </header>
    {mark.quote && <blockquote data-color={color}>{mark.quote}</blockquote>}
    <textarea autoFocus disabled={saving} rows={4} aria-label={tr('批注内容')} placeholder={tr('写下批注…')} value={note}
      onChange={e => setNote(e.currentTarget.value)} />
    {existing && <>
      {mark.replies?.map(r => <details key={r.id} className="mark-reply"><summary>{r.question}</summary><p>{r.answer}</p></details>)}
      <div className="mark-options">
        <button className="text-button" disabled={changed} onClick={bind}>{tr('重新定位')}</button>
        <button className="text-button" disabled={changed} onClick={knowledge}>{mark.knowledge ? tr('打开知识笔记') : tr('转为知识笔记')}</button>
        {ask && <button className="text-button" disabled={changed} onClick={ask}>{mark.replies?.length ? tr('继续追问') : tr('问 AI')}</button>}
        <button className="text-button" disabled={changed} onClick={() => save({...mark, review_at: mark.review_at ? undefined : Date.now()})}>
          {mark.review_at ? tr('移出复习') : tr('加入复习')}</button>
      </div>
    </>}
    <footer>
      {existing && <button className="text-button" title="Alt+Delete" disabled={saving} onClick={() => save(mark, true)}>{tr('删除标注')}</button>}
      <button className="plain-button" disabled={saving} onClick={cancel}>{tr('取消')}</button>
      <button className="primary-button" disabled={!valid || saving} onClick={submit}>{tr('保存')}</button>
    </footer>
  </section>
}

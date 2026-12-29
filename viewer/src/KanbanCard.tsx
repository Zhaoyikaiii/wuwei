import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent} from 'react'
import {useQuery, useQueryClient} from '@tanstack/react-query'
import {boardItems, errorText, readStorage, saveSharedView, type BoardTracking} from './api'
import {CardResizeHandles, useCardDrag} from './WalkLayer'
import {useDesk} from './desk'
import {PathLabel} from './ui/path-label'
import {groupColors, groupLabel, noteGroups} from './groupState'
import {Icon} from './Icon'
import {AddToLane, KanbanLanes} from './KanbanLanes'
import {KanbanReview, type TaskReview} from './KanbanReview'
import {reverseMoves, SelectLane, SelectionBar, useBoardSelection, writeBoardMoves} from './KanbanSelection'
import {boardStage, findBoardSession, KanbanTask, useBoardTasks} from './KanbanTask'
import {tr} from './i18n'
import {boardColumns, boardDefaults, boardEdit, boardFields, boardFolder, boardParents, canMove, defaultBoard} from './kanban'
import {readingArea} from './boardViewport'
import {propertyRuleFor} from './queryBuilder'
import type {BoardItem, BoardMoveRequest, BoardReviewSession, ViewRule} from './mygo'
import {noteSize, type Rect} from './boardGeometry'
import type {GlobalData} from './globalTypes'
import type {Walk} from './useWalk'

type Sheet = {name: string; anchor: string; field: string; rect: Rect; pinned: boolean; restore?: Rect; all?: boolean; autoSize?: boolean}
const limits = {...noteSize, maxW: 5600}
const dragType = 'application/x-wuwei-kanban'
const labels = () => ({todo: tr('待处理'), in_progress: tr('进行中'), blocked: tr('已阻塞'), done: tr('已完成'),
  not_started: tr('未开始'), reviewing: tr('复习中'), completed: tr('已完成'),
  active: tr('活跃'), paused: tr('暂停'), archived: tr('已归档'), draft: tr('草稿'), verified: tr('已验证'),
  confirmed: tr('已确认'), planned: tr('已计划'), superseded: tr('已替代')}) as Record<string, string>
const fieldName = (key: string) => {
  if (key === 'status') return tr('状态')
  if (key === 'study_status') return tr('学习状态')
  if (key === 'project_category') return tr('项目分类')
  if (key === 'priority') return tr('优先级')
  return key
}

function validRect(rect?: Rect): rect is Rect {
  return !!rect && [rect.x, rect.y, rect.w, rect.h].every(Number.isFinite) &&
    rect.w >= limits.minW && rect.h >= limits.minH && rect.w <= limits.maxW && rect.h <= limits.maxH
}

// The canvas viewport is measured in zoomed world coordinates. Size a focused board in screen pixels.
function boardSize(large = false) {
  const plot = document.querySelector('.global-plot')
  const width = plot?.clientWidth || window.innerWidth
  const w = Math.max(limits.minW, Math.min(large ? limits.maxW : 1080, width - (width < 680 ? 32 : 48)))
  const area = plot?.clientHeight ? readingArea(plot, w) : {width: w, height: window.innerHeight - 180}
  return {w: Math.max(limits.minW, Math.floor(Math.min(w, area.width))),
    h: Math.max(limits.minH, Math.floor(Math.min(large ? limits.maxH : 660, area.height)))}
}

function centered(walk: Walk, large = false) {
  const view = walk.viewportCenter.current
  const {w, h} = boardSize(large)
  return {x: view.x - w / 2, y: view.y - h / 2 - 12, w, h}
}

// 看板是画布上的视图，不能把它当成笔记路径写入工作组。
export function useKanban(walk: Walk, desk: ReturnType<typeof useDesk>, data: GlobalData, days: number) {
  const key = 'wuwei.kanban.v1.' + JSON.stringify([walk.root, walk.group.id])
  const load = () => {
    const saved = readStorage<Sheet | null>(key, null)
    const sheet: Sheet | null = saved?.pinned && validRect(saved.rect) && typeof saved.name === 'string'
      ? {...saved, anchor: typeof saved.anchor === 'string' ? saved.anchor : '', restore: validRect(saved.restore) ? saved.restore : undefined} : null
    return {key, sheet, docked: false, focus: 0}
  }
  const [state, set] = useState(load)
  if (state.key !== key) set(load())
  const sheet = state.key === key ? state.sheet : null
  const view = desk.info.views.find(v => v.name === sheet?.name)
  const preferred = useMemo(() => defaultBoard(desk.schema, desk.info.views,
    sheet?.pinned ? sheet.name : readStorage<Sheet | null>(key, null)?.name),
  [desk.schema, desk.info.views, key, sheet?.pinned, sheet?.name])
  function change(next: Sheet | null, reopen = false) {
    // 临时查看另一个视图时保留已固定的看板，关闭临时看板即可回来。
    const restorePinned = !next && !sheet?.pinned ? load().sheet : null
    set({key, sheet: next || restorePinned, docked: false, focus: state.focus + Number(reopen || !!restorePinned)})
    try {
      if (next?.pinned) localStorage.setItem(key, JSON.stringify(next))
      else if (sheet?.pinned && !reopen) localStorage.removeItem(key)
    } catch (e) { desk.setIssue(errorText(e)) }
  }
  function open(v: ViewRule, anchor: string) {
    const pinned = load().sheet
    const saved = sheet?.name === v.name ? sheet : pinned?.name === v.name ? pinned : null
    const fields = boardFields(desk.schema, v.entity, v.folder)
    const field = fields.find(k => k === saved?.field) || fields.find(k => k === v.group_by) || fields[0]
    if (!field) { desk.setIssue(tr('此视图没有可分组的枚举属性')); return }
    change(saved ? {...saved, anchor, field} : {
      name: v.name, anchor, field, rect: centered(walk), pinned: false, autoSize: window.innerWidth < 680,
    }, true)
  }
  const {focus, docked} = state
  // A board first opened on a phone can grow into a desktop. Existing
  // desktop pins only shrink temporarily, keeping their saved dimensions.
  const autoSize = sheet?.autoSize && !sheet.restore
  const [fit, setFit] = useState<Pick<Rect, 'w' | 'h'>>()
  useLayoutEffect(() => {
    if (!view || docked) return
    const resize = () => {
      const size = autoSize ? boardSize() : window.innerWidth < 680 ? boardSize(true) : undefined
      if (fit?.w === size?.w && fit?.h === size?.h) return
      setFit(size)
      if (document.querySelector('.kanban-sheet[data-active=true]')) set(s => ({...s, focus: s.focus + 1}))
    }
    let frame = 0
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(resize)
    }
    resize()
    window.addEventListener('resize', schedule)
    return () => { if (frame) cancelAnimationFrame(frame); window.removeEventListener('resize', schedule) }
  }, [view, docked, fit, autoSize])
  const rect = useMemo(() => {
    const stored = sheet?.rect
    if (!stored || !fit) return stored
    const w = autoSize ? fit.w : Math.min(stored.w, fit.w), h = autoSize ? fit.h : Math.min(stored.h, fit.h)
    return {x: stored.x + (stored.w - w) / 2, y: stored.y + (stored.h - h) / 2, w, h}
  }, [sheet?.rect, fit, autoSize])
  const minimize = useCallback(() => set(s => s.sheet ? {...s, docked: true} : s), [])
  const restore = () => set(s => ({...s, docked: false, focus: s.focus + 1}))
  const panel = sheet && view && rect ? {
    name: sheet.name, rect: docked ? null : rect, focus, docked, minimize, restore,
    close: () => change(null),
    tile: (rect: Rect) => change({...sheet, rect, autoSize: false, restore: undefined}, !walk.visible.length),
    card: <KanbanCard key={JSON.stringify([key, sheet.name])} {...{sheet, rect, view, data, walk, change, days, docked, focus, minimize, restore}} />,
  } : null
  return {open, panel, minimize, preferred}
}

function KanbanCard({sheet, rect, view, data, walk, change, days, docked, focus, minimize, restore}: {
  docked: boolean; focus: number; minimize: () => void; restore: () => void
  sheet: Sheet; rect: Rect; view: ViewRule; data: GlobalData; walk: Walk; change: (next: Sheet | null, reopen?: boolean) => void; days: number
}) {
  const desk = useDesk()
  const root = useRef<HTMLElement>(null)
  const frame = useCardDrag(root, rect, limits, next => {
    if (next.w !== rect.w || next.h !== rect.h) change({...sheet, rect: next, autoSize: false, restore: undefined})
    else change({...sheet, rect: {...sheet.rect, x: sheet.rect.x + next.x - rect.x, y: sheet.rect.y + next.y - rect.y}})
  })
  const [raised, raise] = useState(() => !walk.jump?.focusNote || !!focus)
  const [search, setSearch] = useState('')
  const [stage, setStage] = useState('')
  const following = !!stage
  const [review, setReview] = useState<TaskReview>()
  const tasks = useBoardTasks()
  const allLinks = tasks?.links
  const links = useMemo(() => {
    if (!allLinks || !stage || stage === 'all') return allLinks
    const matched = new Map<string, BoardTracking[]>()
    for (const [path, rows] of allLinks) {
      const subset = rows.filter(l => boardStage(l) === stage)
      if (subset.length) matched.set(path, subset)
    }
    return matched
  }, [allLinks, stage])
  const [parent, setParent] = useState('')
  const [moving, setMoving] = useState<BoardItem & {field: string}>()
  const saving = useRef(false)
  const focusAfterMove = useRef('')
  const [over, setOver] = useState('')
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const [notice, setNotice] = useState('')
  const [undo, setUndo] = useState<BoardMoveRequest>()
  const [failedPath, setFailedPath] = useState('')
  const {anchor} = sheet
  const cache = useQueryClient()
  const options = useMemo(() => boardFields(desk.schema, view.entity, view.folder), [desk.schema, view.entity, view.folder])
  const field = options.find(k => k === sheet.field) || options.find(k => k === view.group_by) || options[0] || ''
  const constrained = !!view.where && Object.hasOwn(view.where, field)
  const all = constrained && sheet.field === field && sheet.all === true
  const request = {view: {name: view.name, active_note: anchor, recent_days: days}, field,
    fields: view.card_fields, all_values: all}
  const query = useQuery({
    enabled: !!field && !docked,
    queryKey: ['kanban', desk.root, request, desk.revision],
    queryFn: ({signal}) => boardItems(desk.root, request, signal),
    placeholderData: (prev, prevQuery) => prevQuery?.queryKey[1] === desk.root && JSON.stringify(prevQuery.queryKey[2]) === JSON.stringify(request) ? prev : undefined,
    networkMode: 'always', retry: false, gcTime: 0,
  })
  const items = query.data
  const followedCount = useMemo(() => allLinks?.size ? items?.filter(item => allLinks.has(item.path)).length ?? 0 : 0, [items, allLinks])
  const groupsByPath = useMemo(() => noteGroups(walk.groups, walk.group.id), [walk.groups, walk.group.id])
  const parents = useMemo(() => {
    const {byNote, byRelation} = boardParents(items || [], data.edges, view.tree_scope)
    const titles = new Map(data.nodes.map(n => [n.path, n.title]))
    const names = new Map<string,string>(), relations = new Map<string,string>()
    for (const e of byNote.values()) {
      relations.set(e.target, e.relation)
      names.set(e.target, titles.get(e.target) || e.target)
    }
    return {byNote, byRelation, titles, names, relations}
  }, [items, data, view.tree_scope])
  const q = search.trim().toLowerCase()
  const visible = useMemo(() => {
    const values = labels()
    return (items || []).filter(item => {
      const owner = parents.byNote.get(item.path)?.target || ''
      if ((parent && owner !== parent) || (following && !links?.has(item.path))) return false
      return !q || findBoardSession(links?.get(item.path), q) || [item.title, item.path, item.value,
        !item.value ? tr('未分组') : Object.hasOwn(values, item.value) ? values[item.value] : '',
        parents.names.get(owner), ...Object.values(item.fields || {})].join(' ').toLowerCase().includes(q)
    })
  }, [items, parent, parents, q, following, links])
  const columns = useMemo(() => boardColumns(desk.schema, field, view.entity, items || [], view.folder), [desk.schema, field, view.entity, items, view.folder])
  const shown = new Set(visible.map(n => n.path))
  const names = labels()
  const label = (v: string) => !v ? tr('未分组') : Object.hasOwn(names, v) ? names[v] : v
  const compact = rect.w < 560
  const moves = useMemo(() => new Map(items?.map(item => {
    const rule = propertyRuleFor(desk.schema, field, item.entity, item.path)
    return [item, columns.filter(c => canMove(rule, item.value, c.value))]
  })), [columns, items, desk.schema, field])
  const disabled = busy || !!query.error || query.isPlaceholderData
  const mode = useBoardSelection(desk.schema, field, visible, moves)
  const selecting = !!mode.cards
  const lanes = query.isPending ? [] : columns.map(column => {
    const rows = column.items.filter(n => shown.has(n.path))
    const lane = {column, rows, value: column.value, title: label(column.value), count: rows.length, writable: column.writable}
    const action = selecting ? <SelectLane mode={mode} title={lane.title} rows={rows} disabled={disabled} />
      : <AddToLane lane={lane} create={view.entity ? create : undefined} disabled={disabled} />
    return {...lane, action}
  })
  const dragging = !selecting && !disabled && moving && moving.field === field && visible.find(i =>
    i.path === moving.path && i.value === moving.value && i.entity === moving.entity && i.content_hash === moving.content_hash)
  function resetDrag() { setMoving(undefined); setOver('') }
  useLayoutEffect(() => {
    if (busy || query.isFetching || !focusAfterMove.current) return
    const path = focusAfterMove.current
    focusAfterMove.current = ''
    if (!root.current || docked || (document.activeElement !== document.body && !root.current.contains(document.activeElement))) return
    const target = Array.from(root.current.querySelectorAll<HTMLButtonElement>('.kb-open')).find(el => el.dataset.path === path)
    if (target) target.focus()
    else root.current.querySelector('input')?.focus()
  }, [busy, docked, query.isFetching])
  function create(value: string) {
    raise(false)
    const relation = parents.relations.get(parent)
    const folder = boardFolder(desk.schema, view, relation ? parent : '')
    desk.newNote(folder, relation ? {from: parent} : {}, {
      entity: view.entity, values: boardDefaults(desk.schema, view, field, value, folder), title: tr('新建 · {0}', label(value)), relation, reverse: !!relation,
    })
  }
  function openNote(path: string, group = groupsByPath.get(path)?.[0]) {
    raise(false)
    if (!group) walk.open(path, undefined, {x: rect.x + rect.w, y: rect.y + rect.h / 2})
    // Opening a new sheet alone does not focus its content or frame it at the current zoom.
    walk.locateInGroup(group?.id ?? walk.group.id, path)
  }
  useEffect(() => {
    if (focus && !docked && !root.current?.contains(document.activeElement)) root.current?.focus({preventScroll: true})
  }, [focus, docked])
  function expand() {
    change({...sheet, rect: sheet.restore || centered(walk, true), restore: sheet.restore ? undefined : sheet.rect}, true)
  }
  function cancelSelection() {
    if (saving.current) return
    mode.cancel()
    setIssue(''); setFailedPath('')
    root.current?.focus({preventScroll: true})
  }
  function navigate(e: KeyboardEvent<HTMLElement>) {
    if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
    const target = e.target as HTMLElement
    if (selecting && e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation(); cancelSelection(); return
    }
    const input = e.currentTarget.querySelector<HTMLInputElement>('input[type=search]')
    if (target === input) {
      if (e.key === 'Escape') {
        e.stopPropagation(); e.preventDefault()
        if (search) setSearch('')
        else root.current?.focus()
      } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
        e.preventDefault(); e.stopPropagation()
        if (e.key === 'Enter' && visible.length === 1) openNote(visible[0].path)
        else e.currentTarget.querySelector<HTMLButtonElement>('.kb-open')?.focus()
      }
      return
    }
    if (target.closest('select')) return
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopPropagation(); minimize(); return
    }
    if (e.key === '/' && input) {
      e.preventDefault(); e.stopPropagation(); input.focus(); input.select()
      return
    }
    if ((e.key === ' ' || e.key === 'Enter') && target.closest('button')) e.stopPropagation()
    if (!target.matches('.kb-open') || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
    e.preventDefault(); e.stopPropagation()
    const lane = target.closest('section')!
    const cards = (section: Element) => Array.from(section.querySelectorAll<HTMLElement>('.kb-open:enabled'))
    const list = cards(lane), index = list.indexOf(target)
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const lanes = Array.from(e.currentTarget.querySelectorAll('.kb-lanes>section')).filter(s => s.querySelector('.kb-open:enabled'))
      const next = lanes[lanes.indexOf(lane) + (e.key === 'ArrowLeft' ? -1 : 1)]
      if (next) {
        const adjacent = cards(next)
        adjacent[Math.min(index, adjacent.length - 1)].focus()
      }
    } else if (e.key === 'ArrowUp' && index === 0) input?.focus()
    else list[e.key === 'Home' ? 0 : e.key === 'End' ? list.length - 1 : index + (e.key === 'ArrowUp' ? -1 : 1)]?.focus()
  }
  useEffect(() => {
    function outside(e: PointerEvent) { if (!root.current?.contains(e.target as Node)) raise(false) }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [])
  async function move(item: BoardItem, next: string, accepting?: BoardReviewSession[]) {
    resetDrag()
    if (selecting || disabled || saving.current || !moves.get(item)?.some(c => c.value === next)) return
    if (item.content_hash && mode.eligible.has(item.path)) {
      return commitMoves({
        field,
        ...(accepting?.length ? {review: true, review_sessions: accepting} : {}),
        moves: [{path: item.path, entity: item.entity, from: item.value, to: next, expected_hash: item.content_hash}],
      })
    }
    saving.current = true
    setIssue(''); setNotice(''); setUndo(undefined); setBusy(true)
    try {
      // Legacy boards and missing or retired enum values still need a
      // single-note repair. Never fall back here after a rejected batch.
      await desk.drafts.editSavedNote(item.path, doc => {
        if (!root.current || !doc.content_hash || doc.path !== item.path || (doc.entity || '') !== item.entity) {
          throw Error(tr('属性已变化，请刷新看板后重试'))
        }
        if (item.content_hash && item.content_hash !== doc.content_hash) throw Error(tr('笔记版本已变化，请刷新看板后重试'))
        return boardEdit(desk.schema, item, field, next, doc.content)
      })
      if (!root.current) return
      focusAfterMove.current = item.path
      setNotice(constrained && !all ? tr('已移至「{0}」，结果按原筛选更新', label(next)) : tr('已移至「{0}」', label(next)))
      await query.refetch()
    } catch (e) {
      if (!root.current) return
      setFailedPath(item.path); setIssue(errorText(e))
      void query.refetch()
    } finally { saving.current = false; setBusy(false) }
  }
  async function commitMoves(batch?: BoardMoveRequest, revert = false) {
    if (disabled || saving.current || !batch?.moves.length || batch.field !== field || (!revert && mode.stale)) return
    const pending = batch.moves.find(move => desk.drafts.hasPending(move.path))
    if (pending) {
      if (!revert) { setNotice(''); setUndo(undefined) }
      setFailedPath(pending.path)
      setIssue(tr('请先处理笔记的草稿或冲突'))
      return
    }
    saving.current = true
    setBusy(true); setIssue(''); setNotice(''); setFailedPath(''); setUndo(undefined)
    try {
      const hashes = await writeBoardMoves(desk, batch)
      if (!root.current) return
      mode.cancel()
      setUndo(revert ? undefined : reverseMoves(desk.schema, batch, hashes))
      focusAfterMove.current = batch.moves[0].path
      const to = label(batch.moves[0].to)
      setNotice(revert ? tr('已撤销移列') : batch.moves.length > 1 ? tr('已将 {0} 张卡片移至「{1}」', batch.moves.length, to) :
        constrained && !all ? tr('已移至「{0}」，结果按原筛选更新', to) : tr('已移至「{0}」', to))
      await query.refetch()
    } catch (e) {
      if (!root.current) return
      mode.cancel()
      const conflict = e instanceof Error && 'status' in e && e.status === 409
      const path = conflict && 'path' in e ? e.path : ''
      setFailedPath(batch.moves.length === 1 ? batch.moves[0].path : batch.moves.find(m => m.path === path)?.path ?? '')
      setIssue(!conflict ? errorText(e) : revert ? tr('笔记版本已变化，未撤销移列') : tr('笔记版本已变化，未移动卡片'))
      void query.refetch()
    } finally { saving.current = false; setBusy(false) }
  }
  async function saveLayout() {
    if (saving.current) return
    saving.current = true
    setBusy(true); setIssue(''); setNotice(''); setFailedPath(''); setUndo(undefined)
    try {
      const asList = view.layout === 'kanban' && view.group_by === field
      await saveSharedView(desk.root, {...view, layout: asList ? 'list' : 'kanban', group_by: asList ? undefined : field})
      desk.refresh()
      setNotice(asList ? tr('默认以列表打开') : tr('默认以看板打开'))
    } catch (e) { setIssue(errorText(e)) } finally { saving.current = false; setBusy(false) }
  }
  const pin = sheet.pinned ? tr('取消固定看板') : tr('固定到当前工作组')
  const filtered = !!(parent || q || following)
  const empty = !visible.length && filtered && !!items && !query.error
  const allLabel = field === 'status' ? tr('全部状态') : tr('全部取值')
  const undoButton = !selecting && undo?.field === field && <button type="button" className="text-button"
    title={tr('恢复原分组，已触发的工作流会保留')} disabled={disabled} onClick={() => void commitMoves(undo, true)}>{tr('撤销移列')}</button>
  function refresh() {
    setIssue(''); setNotice(''); setUndo(undefined)
    void query.refetch()
    void cache.invalidateQueries({queryKey: ['personal', 'tracking', desk.root]})
  }
  const reviewed = review && items?.find(item => item.path === review.item.path)
  const canFinish = reviewed && field === 'status' && mode.eligible.has(reviewed.path) && moves.get(reviewed)?.some(c => c.value === 'done')
  return <>
    {tasks && review && !docked && <KanbanReview root={desk.root} review={review}
      links={tasks.links.get(review.item.path) ?? []} open={tasks.open}
      current={!disabled && !!reviewed && reviewed.entity === review.item.entity && reviewed.value === review.item.value &&
        reviewed.content_hash === review.item.content_hash && field === review.field}
      close={() => setReview(undefined)} openNote={() => openNote(review.item.path)}
      finish={canFinish ? sessions => void move(reviewed, 'done', sessions) : undefined}
      reversible={!!reviewed && canMove(propertyRuleFor(desk.schema, field, reviewed.entity, reviewed.path), 'done', reviewed.value)} />}
  <article ref={root} className="walk-card kanban-sheet" style={frame.style} data-active={raised} hidden={docked} tabIndex={-1}
    aria-label={tr('看板 · {0}', view.name)} onPointerDownCapture={() => raise(true)} onFocusCapture={() => raise(true)}
    onKeyDown={navigate}>
    <button className="open-sheet" aria-label={tr('放大阅读')} onClick={restore} />
    <div className="card-handle" onPointerDown={e => frame.down(e)} {...frame.bind}
      onDoubleClick={e => { if (!(e.target as Element).closest('button')) expand() }}>
      <Icon name="kanban" /><h2 title={view.name}>{view.name}</h2><small>{visible.length}</small>
      <button className="icon-button" title={pin} aria-label={pin} aria-pressed={sheet.pinned}
        onClick={() => change({...sheet, pinned: !sheet.pinned})}><Icon name="pin" /></button>
      <button className="icon-button" disabled={!field || busy || query.isFetching} aria-label={tr('刷新看板')} title={tr('刷新看板')} onClick={refresh}><Icon name="refresh" /></button>
      <button className="icon-button" aria-label={tr('收起看板')} title={tr('收起看板')} onClick={minimize}><Icon name="dock" /></button>
      <button className="icon-button" aria-label={tr('切换看板大小')} title={tr('切换看板大小')} onClick={expand}><Icon name={sheet.restore ? 'shrink' : 'expand'} /></button>
      <button className="icon-button close-card" aria-label={tr('关闭看板')} title={tr('关闭看板')} onClick={() => change(null)}><Icon name="close" /></button>
    </div>
    {selecting ? <SelectionBar mode={mode} disabled={disabled} busy={busy} cancel={cancelSelection}
      submit={() => void commitMoves(mode.request)} label={label} schema={desk.schema} /> :
    !field ? <div className="kb-error" role="alert">{tr('此视图没有可分组的枚举属性')}</div> : <div className="kb-controls">
      <select aria-label={tr('分组字段')} value={field} disabled={busy} onChange={e => {
        resetDrag(); setParent(''); setIssue(''); setNotice(''); setUndo(undefined); change({...sheet, field: e.target.value, all: false})
      }}>{options.map(k => <option key={k} value={k}>{tr('按{0}分组', fieldName(k))}</option>)}</select>
      {constrained && <button disabled={busy} aria-pressed={all} onClick={() => {
        resetDrag(); setNotice(''); setIssue(''); setUndo(undefined); change({...sheet, field, all: !all})
      }}>{allLabel}</button>}
      {(parents.names.size > 0 || parent) && <select aria-label={tr('按归属筛选')} value={parent} onChange={e => setParent(e.target.value)}>
        <option value="">{tr('全部归属')}</option>
        {parent && !parents.names.has(parent) && <option value={parent}>{parent}</option>}
        {[...parents.names].map(([path,title]) => <option key={path} value={path} title={path}>{title}</option>)}
      </select>}
      <input type="search" aria-label={tr('筛选看板')} aria-keyshortcuts="/" placeholder={followedCount ? tr('筛选或 @会话') : tr('筛选看板')} value={search} onChange={e => setSearch(e.target.value)} />
      {(followedCount > 0 || following) && <button type="button" className="kb-follow" aria-pressed={following}
        aria-label={tr('只看跟进')} onClick={() => setStage(following ? '' : 'all')}>
        {tr('只看跟进')} <small>{followedCount}</small>
      </button>}
      {following && <select aria-label={tr('跟进状态')} value={stage} onChange={e => setStage(e.target.value)}>
        <option value="all">{tr('全部跟进')}</option>
        <option value="attention">{tr('需要处理')}</option>
        <option value="active">{tr('运行中')}</option>
        <option value="done">{tr('本轮完成')}</option>
        <option value="stale">{tr('进度未更新')}</option>
      </select>}
      <div className="kb-view-actions">
        {mode.eligible.size > 0 && <button className="kb-select" type="button" aria-label={tr('多选卡片')} disabled={disabled}
          onClick={() => { resetDrag(); setIssue(''); mode.start(); root.current?.focus({preventScroll: true}) }}>{tr('多选')}</button>}
        <button className="kb-layout" disabled={busy} onClick={() => void saveLayout()} title={tr('写入共享视图配置')}>
          {view.layout === 'kanban' && view.group_by === field ? tr('设为默认列表') : tr('设为默认看板')}
        </button>
      </div>
    </div>}
    {query.error || issue ? <div role="alert" className="kb-error">{issue || errorText(query.error)}
      {issue && failedPath && <><code title={failedPath}>{failedPath}</code>
        <button className="text-button" onClick={() => openNote(failedPath)}>{tr('打开该笔记')}</button></>}
      {issue && undoButton}</div> :
      !selecting && notice && <div className="kb-notice" role="status">{notice}{undoButton}</div>}
    {!selecting && empty && <div className="kb-notice" role="status">{tr('没有匹配的笔记')}
      <button className="text-button" onClick={() => { setSearch(''); setParent(''); setStage(''); root.current?.querySelector('input')?.focus() }}>{tr('清除筛选')}</button>
    </div>}
    {!filtered && !query.error && !query.isFetching && items?.length === 0 && constrained && !all &&
      <div className="kb-notice" role="status">{tr('当前视图没有匹配的笔记。点「{0}」可放宽分组筛选。', allLabel)}</div>}
    <KanbanLanes lanes={lanes} compact={compact} dragging={!!dragging} aria-busy={busy || query.isFetching}
      filter={filtered ? JSON.stringify([q, parent, stage]) : ''}
      onDragLeave={e => { if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setOver('') }}>{active => <>
      {!!field && !query.error && (!columns.length || query.isPending) &&
        <div role="status" className="kb-empty">{query.isPending ? tr('正在读取视图…') : tr('暂无笔记')}</div>}
      {lanes.map(lane => {
        const {column, value, rows} = lane
        const tabIndex = active !== undefined && value !== active ? -1 : undefined
        const valid = dragging && moves.get(dragging)?.includes(column)
        return <section key={value} data-value={value} aria-label={label(value)} data-over={!!valid && over === value}
          data-blocked={!!dragging && !valid && dragging.value !== value}
          onDragLeave={e => { if (over === value && !(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setOver('') }}
          onDragOver={e => { if (dragging) { e.preventDefault(); e.dataTransfer.dropEffect = valid ? 'move' : 'none'; setOver(value) } }}
          onDrop={e => { e.preventDefault(); e.stopPropagation()
            if (valid && e.dataTransfer.getData(dragType) === dragging.path) void move(dragging, value)
            else resetDrag()
          }}>
          {!compact && <header><strong title={value}>{lane.title}</strong><small>{lane.count}</small>
            {lane.action}
          </header>}
          {/* Browsers can tab to a scrollable stack even when its children are outside the tab order. */}
          <div className="kb-stack" tabIndex={tabIndex}>
            {rows.map(item => {
              const parentPath = parents.byNote.get(item.path)?.target
              const meta = (view.card_fields?.length ? view.card_fields.map(key => {
                const path = parents.byRelation.get(item.path)?.get(key)
                return path ? parents.titles.get(path) || path : item.fields?.[key] && fieldName(key) + ' · ' + item.fields[key]
              }) : [parentPath && parents.names.get(parentPath)]).filter(Boolean)
              const targets = moves.get(item) || []
              const groups = groupsByPath.get(item.path)
              const hint = groups ? tr('定位到工作组「{0}」', groupLabel(groups[0])) : tr('在当前工作组打开')
              const eligible = mode.eligible.has(item.path)
              const selected = mode.cards?.has(item.path)
              return <div className="kb-item" key={item.path} data-moving={dragging === item} data-selected={selected} draggable={!selecting && !disabled && targets.length > 0}
                onDragStart={e => {
                  if (selecting || disabled || !targets.length) { e.preventDefault(); return }
                  e.stopPropagation(); e.dataTransfer.setData(dragType, item.path); e.dataTransfer.effectAllowed = 'move'
                  setMoving({...item, field})
                }} onDragEnd={resetDrag}>
                <button className="kb-open" data-path={item.path} tabIndex={tabIndex} aria-pressed={selected} disabled={selecting && (disabled || !eligible)}
                  title={selecting ? item.path : hint + '\n' + item.path} onClick={() => selecting ? mode.toggle([item]) : openNote(item.path)}>
                  {selecting && eligible && <span className="kb-check" aria-hidden="true">{selected && <Icon name="check" />}</span>}
                  <strong title={item.title || item.path}>{item.title || item.path.split('/').at(-1)}</strong>
                  <small>{meta.length ? meta.join(' · ') : <PathLabel path={item.path} />}</small>
                </button>
                {!selecting && groups && <div className="kb-groups">
                  {groups.map(group => {
                    const name = groupLabel(group)
                    return <button key={group.id} type="button" tabIndex={tabIndex} data-current={group.id === walk.group.id}
                      title={tr('定位到工作组「{0}」', name)} aria-label={tr('在工作组「{0}」中定位「{1}」', name, item.title || item.path)}
                      onClick={() => openNote(item.path, group)}>
                      <i style={{background: groupColors[group.color][1]}} /><span>{name}</span>
                    </button>
                  })}
                </div>}
                {!selecting && <KanbanTask item={item} field={field} disabled={disabled} search={q} tabIndex={tabIndex}
                  links={links?.get(item.path)} inspect={link => setReview({item, field, link})} />}
                {!selecting && targets.length > 0 && <label className="kb-move row-actions"><Icon name="more" />
                  <select tabIndex={tabIndex} aria-label={tr('移动「{0}」', item.title || item.path)} title={tr('移动到其他列')} disabled={disabled}
                    value="" onChange={e => void move(item, e.target.value)}>
                    <option disabled value="">{tr('移至…')}</option>
                    {targets.map(c => <option key={c.value} value={c.value}>{label(c.value)}</option>)}
                  </select></label>}
              </div>
            })}
            {!rows.length && !empty && !query.error && <div className="kb-empty">{dragging && valid ? tr('松开放到这里') : tr('暂无笔记')}</div>}
          </div>
        </section>
      })}
    </>}</KanbanLanes>
    <CardResizeHandles frame={frame} />
  </article></>
}

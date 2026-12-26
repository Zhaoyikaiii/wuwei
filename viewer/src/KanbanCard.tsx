import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent} from 'react'
import {useQuery, useQueryClient} from '@tanstack/react-query'
import {boardItems, errorText, readStorage, saveSharedView} from './api'
import {CardResizeHandles, useCardDrag} from './WalkLayer'
import {useDesk} from './desk'
import {groupColors, groupLabel, noteGroups} from './groupState'
import {Icon} from './Icon'
import {KanbanTask} from './KanbanTask'
import {tr} from './i18n'
import {boardColumns, boardDefaults, boardEdit, boardFields, boardParents, canMove, defaultBoard} from './kanban'
import {readingArea} from './boardViewport'
import {propertyRuleFor} from './queryBuilder'
import type {BoardItem, ViewRule} from './mygo'
import {noteSize, type Rect} from './boardGeometry'
import type {GlobalData} from './globalTypes'
import type {Walk} from './useWalk'

type Sheet = {name: string; anchor: string; field: string; rect: Rect; pinned: boolean; restore?: Rect; all?: boolean}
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
    change(saved ? {...saved, anchor, field} : {name: v.name, anchor, field, rect: centered(walk), pinned: false}, true)
  }
  const {focus, docked} = state
  // Shrink a desktop pin on phones without saving the temporary size back to the workgroup.
  const [compact, setCompact] = useState<Pick<Rect, 'w' | 'h'>>()
  useLayoutEffect(() => {
    if (!view || docked) return
    const resize = () => {
      const size = window.innerWidth < 680 ? boardSize(true) : undefined
      if (compact?.w === size?.w && compact?.h === size?.h) return
      setCompact(size)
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
  }, [view, docked, compact])
  const rect = useMemo(() => {
    const stored = sheet?.rect
    if (!stored || !compact) return stored
    const w = Math.min(stored.w, compact.w), h = Math.min(stored.h, compact.h)
    return {x: stored.x + (stored.w - w) / 2, y: stored.y + (stored.h - h) / 2, w, h}
  }, [sheet?.rect, compact])
  const minimize = useCallback(() => set(s => s.sheet ? {...s, docked: true} : s), [])
  const restore = () => set(s => ({...s, docked: false, focus: s.focus + 1}))
  const panel = sheet && view && rect ? {
    name: sheet.name, rect: docked ? null : rect, focus, docked, minimize, restore,
    close: () => change(null),
    tile: (rect: Rect) => change({...sheet, rect, restore: undefined}, !walk.visible.length),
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
  const frame = useCardDrag(root, rect, limits, rect => change({...sheet, rect, restore: undefined}))
  const [raised, raise] = useState(() => !walk.jump?.focusNote || !!focus)
  const [search, setSearch] = useState('')
  const [parent, setParent] = useState('')
  const [moving, setMoving] = useState<BoardItem>()
  const saving = useRef(false)
  const focusAfterMove = useRef('')
  const [over, setOver] = useState('')
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const [notice, setNotice] = useState('')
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
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase()
    const values = labels()
    return (items || []).filter(item => {
      const owner = parents.byNote.get(item.path)?.target || ''
      return (!parent || owner === parent) && (!q || [item.title, item.path, item.value,
        !item.value ? tr('未分组') : Object.hasOwn(values, item.value) ? values[item.value] : '',
        parents.names.get(owner), ...Object.values(item.fields || {})].join(' ').toLowerCase().includes(q))
    })
  }, [items, parent, parents, search])
  const columns = useMemo(() => boardColumns(desk.schema, field, view.entity, items || [], view.folder), [desk.schema, field, view.entity, items, view.folder])
  const shown = new Set(visible.map(n => n.path))
  const names = labels()
  const label = (v: string) => !v ? tr('未分组') : Object.hasOwn(names, v) ? names[v] : v
  const moves = useMemo(() => new Map(items?.map(item => {
    const rule = propertyRuleFor(desk.schema, field, item.entity, item.path)
    return [item, columns.filter(c => canMove(rule, item.value, c.value))]
  })), [columns, items, desk.schema, field])
  const disabled = busy || !!query.error || query.isPlaceholderData
  const dragging = !disabled && moving && visible.find(i => i.path === moving.path && i.value === moving.value && i.entity === moving.entity)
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
    const folder = view.folder ? view.folder + '/' : relation ? parent.slice(0, parent.lastIndexOf('/') + 1) : ''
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
  function navigate(e: KeyboardEvent<HTMLElement>) {
    if (e.nativeEvent.isComposing || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
    const target = e.target as HTMLElement
    const input = e.currentTarget.querySelector('input')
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
    if (e.key === '/' && input) {
      e.preventDefault(); e.stopPropagation(); input.focus(); input.select()
      return
    }
    if ((e.key === ' ' || e.key === 'Enter') && target.closest('button')) e.stopPropagation()
    if (!target.matches('.kb-open') || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
    e.preventDefault(); e.stopPropagation()
    const lane = target.closest('section')!
    const cards = (section: Element) => Array.from(section.querySelectorAll<HTMLElement>('.kb-open'))
    const list = cards(lane), index = list.indexOf(target)
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const lanes = Array.from(e.currentTarget.querySelectorAll('.kb-lanes>section')).filter(s => s.querySelector('.kb-open'))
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
  async function move(item: BoardItem, next: string) {
    resetDrag()
    if (disabled || saving.current || !moves.get(item)?.some(c => c.value === next)) return
    saving.current = true
    setIssue(''); setNotice(''); setBusy(true)
    try {
      // Use a separate hash-checked write. A rejected move must never leave a draft in an open editor.
      await desk.drafts.editSavedNote(item.path, doc => {
        if (!root.current || !doc.content_hash || doc.path !== item.path || (doc.entity || '') !== item.entity) {
          throw Error(tr('属性已变化，请刷新看板后重试'))
        }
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
  async function saveLayout() {
    if (saving.current) return
    saving.current = true
    setBusy(true); setIssue(''); setNotice(''); setFailedPath('')
    try {
      const asList = view.layout === 'kanban' && view.group_by === field
      await saveSharedView(desk.root, {...view, layout: asList ? 'list' : 'kanban', group_by: asList ? undefined : field})
      desk.refresh()
      setNotice(asList ? tr('默认以列表打开') : tr('默认以看板打开'))
    } catch (e) { setIssue(errorText(e)) } finally { saving.current = false; setBusy(false) }
  }
  const pin = sheet.pinned ? tr('取消固定看板') : tr('固定到当前工作组')
  const filtered = !!(parent || search.trim())
  const empty = !visible.length && filtered && !!items && !query.error
  const allLabel = field === 'status' ? tr('全部状态') : tr('全部取值')
  function refresh() {
    setIssue(''); setNotice('')
    void query.refetch()
    void cache.invalidateQueries({queryKey: ['personal', 'tracking', desk.root]})
  }
  return <article ref={root} className="walk-card kanban-sheet" style={frame.style} data-active={raised} hidden={docked} tabIndex={-1}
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
    {!field ? <div className="kb-error" role="alert">{tr('此视图没有可分组的枚举属性')}</div> : <div className="kb-controls">
      <select aria-label={tr('分组字段')} value={field} disabled={busy} onChange={e => {
        resetDrag(); setParent(''); setIssue(''); setNotice(''); change({...sheet, field: e.target.value, all: false})
      }}>{options.map(k => <option key={k} value={k}>{tr('按{0}分组', fieldName(k))}</option>)}</select>
      {constrained && <button disabled={busy} aria-pressed={all} onClick={() => {
        resetDrag(); setNotice(''); setIssue(''); change({...sheet, field, all: !all})
      }}>{allLabel}</button>}
      {(parents.names.size > 0 || parent) && <select aria-label={tr('按归属筛选')} value={parent} onChange={e => setParent(e.target.value)}>
        <option value="">{tr('全部归属')}</option>
        {parent && !parents.names.has(parent) && <option value={parent}>{parent}</option>}
        {[...parents.names].map(([path,title]) => <option key={path} value={path} title={path}>{title}</option>)}
      </select>}
      <input type="search" aria-label={tr('筛选看板')} aria-keyshortcuts="/" placeholder={tr('筛选看板')} value={search} onChange={e => setSearch(e.target.value)} />
      <button className="kb-layout" disabled={busy} onClick={() => void saveLayout()} title={tr('写入共享视图配置')}>
        {view.layout === 'kanban' && view.group_by === field ? tr('此视图默认用列表') : tr('此视图默认用看板')}
      </button>
    </div>}
    {query.error || issue ? <div role="alert" className="kb-error">{issue || errorText(query.error)}
      {issue && failedPath && <button className="text-button" onClick={() => openNote(failedPath)}>{tr('打开该笔记')}</button>}</div> :
      notice && <div className="kb-notice" role="status">{notice}</div>}
    {empty && <div className="kb-notice" role="status">{tr('没有匹配的笔记')}
      <button className="text-button" onClick={() => { setSearch(''); setParent(''); root.current?.querySelector('input')?.focus() }}>{tr('清除筛选')}</button>
    </div>}
    {!filtered && !query.error && !query.isFetching && items?.length === 0 && constrained && !all &&
      <div className="kb-notice" role="status">{tr('当前视图没有匹配的笔记。点「{0}」可放宽分组筛选。', allLabel)}</div>}
    <div className="kb-lanes" aria-busy={busy || query.isFetching}
      onDragLeave={e => { if (!(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setOver('') }}>
      {!!field && !query.error && (!columns.length || query.isPending) &&
        <div role="status" className="kb-empty">{query.isPending ? tr('正在读取视图…') : tr('暂无笔记')}</div>}
      {!query.isPending && columns.map(column => {
        const value = column.value, rows = column.items.filter(n => shown.has(n.path))
        const valid = dragging && moves.get(dragging)?.includes(column)
        return <section key={value} data-value={value} aria-label={label(value)} data-over={!!valid && over === value}
          data-blocked={!!dragging && !valid && dragging.value !== value}
          onDragLeave={e => { if (over === value && !(e.relatedTarget instanceof Node && e.currentTarget.contains(e.relatedTarget))) setOver('') }}
          onDragOver={e => { if (dragging) { e.preventDefault(); e.dataTransfer.dropEffect = valid ? 'move' : 'none'; setOver(value) } }}
          onDrop={e => { e.preventDefault(); e.stopPropagation()
            if (valid && e.dataTransfer.getData(dragType) === dragging.path) void move(dragging, value)
            else resetDrag()
          }}>
          <header><i /><strong title={value}>{label(value)}</strong><small>{rows.length}</small>
            {view.entity && column.writable && <button className="icon-button" title={tr('在「{0}」中新建', label(value))} aria-label={tr('在「{0}」中新建', label(value))}
              disabled={disabled} onClick={() => create(value)}>
              <Icon name="plus" /></button>}
          </header>
          <div className="kb-stack">
            {rows.map(item => {
              const parentPath = parents.byNote.get(item.path)?.target
              const meta = (view.card_fields?.length ? view.card_fields.map(key => {
                const path = parents.byRelation.get(item.path)?.get(key)
                return path ? parents.titles.get(path) || path : item.fields?.[key] && fieldName(key) + ' · ' + item.fields[key]
              }) : [parentPath && parents.names.get(parentPath)]).filter(Boolean)
              const targets = moves.get(item) || []
              const groups = groupsByPath.get(item.path)
              const hint = groups ? tr('定位到工作组「{0}」', groupLabel(groups[0])) : tr('在当前工作组打开')
              return <div className="kb-item" key={item.path} data-moving={dragging === item} draggable={!disabled && targets.length > 0}
                onDragStart={e => {
                  if (disabled || !targets.length) { e.preventDefault(); return }
                  e.stopPropagation(); e.dataTransfer.setData(dragType, item.path); e.dataTransfer.effectAllowed = 'move'
                  setMoving(item)
                }} onDragEnd={resetDrag}>
                <button className="kb-open" data-path={item.path} title={hint + '\n' + item.path} onClick={() => openNote(item.path)}>
                  <strong>{item.title || item.path}</strong>
                  <small data-path={!meta.length}>{meta.length ? meta.join(' · ') : item.path}</small>
                </button>
                {groups && <div className="kb-groups">
                  {groups.map(group => {
                    const name = groupLabel(group)
                    return <button key={group.id} type="button" data-current={group.id === walk.group.id}
                      title={tr('定位到工作组「{0}」', name)} aria-label={tr('在工作组「{0}」中定位「{1}」', name, item.title || item.path)}
                      onClick={() => openNote(item.path, group)}>
                      <i style={{background: groupColors[group.color][1]}} /><span>{name}</span>
                    </button>
                  })}
                </div>}
                <KanbanTask item={item} field={field} disabled={disabled} />
                {targets.length > 0 && <label className="kb-move"><Icon name="more" />
                  <select aria-label={tr('移动「{0}」', item.title || item.path)} title={tr('移动到其他列')} disabled={disabled}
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
    </div>
    <CardResizeHandles frame={frame} />
  </article>
}

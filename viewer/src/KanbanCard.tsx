import {useEffect, useMemo, useRef, useState} from 'react'
import {useQuery} from '@tanstack/react-query'
import {boardItems, errorText, readStorage, saveSharedView} from './api'
import {CardResizeHandles, useCardDrag} from './WalkLayer'
import {useDesk} from './desk'
import {Icon} from './Icon'
import {tr} from './i18n'
import {boardColumns, boardEdit, boardFields, canMove} from './kanban'
import {propertyRuleFor} from './queryBuilder'
import type {BoardItem, ViewRule} from './mygo'
import type {Rect} from './boardGeometry'
import type {GlobalData} from './globalTypes'
import type {Walk} from './useWalk'

type Sheet = {name: string; anchor: string; field: string; rect: Rect; pinned: boolean; restore?: Rect}
const limits = {minW: 360, minH: 248, maxW: 5600, maxH: 3200}
const dragType = 'application/x-wuwei-kanban'
const labels = () => ({todo: tr('待处理'), in_progress: tr('进行中'), blocked: tr('已阻塞'), done: tr('已完成'),
  active: tr('活跃'), paused: tr('暂停'), archived: tr('已归档'), draft: tr('草稿'), verified: tr('已验证'),
  confirmed: tr('已确认'), planned: tr('已计划'), superseded: tr('已替代')}) as Record<string, string>
const fieldName = (key: string) => {
  if (key === 'status') return tr('状态')
  if (key === 'project_category') return tr('项目分类')
  if (key === 'priority') return tr('优先级')
  return key
}

function centered(walk: Walk, large = false) {
  const view = walk.viewportCenter.current
  const w = Math.round(Math.max(limits.minW, Math.min(large ? limits.maxW : 1080, view.width - 48)))
  const h = Math.round(Math.max(limits.minH, Math.min(large ? limits.maxH : 660, view.height - 126)))
  return {x: view.x - w / 2, y: view.y - h / 2 - 12, w, h}
}

// 看板是画布上的视图，不能把它当成笔记路径写入工作组。
export function useKanban(walk: Walk, desk: ReturnType<typeof useDesk>, data: GlobalData, days: number) {
  const key = 'wuwei.kanban.v1.' + JSON.stringify([walk.root, walk.group.id])
  const load = () => {
    const saved = readStorage<Sheet | null>(key, null)
    const sheet = saved?.pinned && saved.rect && [saved.rect.x, saved.rect.y, saved.rect.w, saved.rect.h].every(Number.isFinite) ? saved : null
    return {key, sheet, generation: 0}
  }
  const [state, set] = useState(load)
  if (state.key !== key) set(load())
  const sheet = state.key === key ? state.sheet : null
  const view = desk.info.views.find(v => v.name === sheet?.name)
  function change(next: Sheet | null, reopen = false) {
    // 临时查看另一个视图时保留已固定的看板，关闭临时看板即可回来。
    const restorePinned = !next && !sheet?.pinned ? load().sheet : null
    set({key, sheet: next || restorePinned, generation: state.generation + Number(reopen || !!restorePinned)})
    try {
      if (next?.pinned) localStorage.setItem(key, JSON.stringify(next))
      else if (sheet?.pinned && !reopen) localStorage.removeItem(key)
    } catch (e) { desk.setIssue(errorText(e)) }
  }
  function open(v: ViewRule, anchor: string) {
    const pinned = load().sheet
    const saved = pinned?.name === v.name ? pinned : null
    const fields = boardFields(desk.schema, v.entity)
    const field = saved && fields.includes(saved.field) ? saved.field : v.group_by || fields[0]
    if (!field) { desk.setIssue(tr('此视图没有可分组的枚举属性')); return }
    change({name: v.name, anchor, field, rect: centered(walk), pinned: !!saved}, true)
  }
  return {open, card: sheet && view && <KanbanCard key={key + ':' + state.generation} {...{sheet, view, data, walk, change, days}} />}
}

function KanbanCard({sheet, view, data, walk, change, days}: {
  sheet: Sheet; view: ViewRule; data: GlobalData; walk: Walk; change: (next: Sheet | null) => void; days: number
}) {
  const desk = useDesk()
  const root = useRef<HTMLElement>(null)
  const frame = useCardDrag(root, sheet.rect, limits, rect => change({...sheet, rect, restore: undefined}))
  const [raised, raise] = useState(true)
  const [search, setSearch] = useState('')
  const [parent, setParent] = useState('')
  const [all, setAll] = useState(false)
  const [moving, setMoving] = useState('')
  const [over, setOver] = useState('')
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const [notice, setNotice] = useState('')
  const {field, anchor} = sheet
  const options = useMemo(() => boardFields(desk.schema, view.entity), [desk.schema, view.entity])
  const constrained = !!view.where && Object.hasOwn(view.where, field)
  const request = {view: {name: view.name, active_note: anchor, recent_days: days}, field,
    fields: view.card_fields, all_values: constrained && all}
  const query = useQuery({
    queryKey: ['kanban', desk.root, request, desk.revision],
    queryFn: ({signal}) => boardItems(desk.root, request, signal),
    placeholderData: (prev, prevQuery) => JSON.stringify(prevQuery?.queryKey[2]) === JSON.stringify(request) ? prev : undefined,
    networkMode: 'always', retry: false, gcTime: 0,
  })
  const items = query.data
  const parents = useMemo(() => {
    const paths = new Set(items?.map(n => n.path))
    const titles = new Map(data.nodes.map(n => [n.path, n.title]))
    const byNote = new Map<string,string>(), names = new Map<string,string>(), relations = new Map<string,string>()
    for (const e of data.edges) {
      if (!paths.has(e.source) || !e.is_hierarchy || (view.tree_scope ? e.tree_scope !== view.tree_scope : e.relation !== 'belongs_to')) continue
      byNote.set(e.source, e.target)
      relations.set(e.target, e.relation)
      names.set(e.target, titles.get(e.target) || e.target)
    }
    return {byNote, names, relations}
  }, [items, data, view.tree_scope])
  const visible = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (items || []).filter(item => {
      const owner = parents.byNote.get(item.path) || ''
      return (!parent || owner === parent) && (!q || [item.title, item.path, parents.names.get(owner), ...Object.values(item.fields || {})].join(' ').toLowerCase().includes(q))
    })
  }, [items, parent, parents, search])
  const columns = useMemo(() => boardColumns(desk.schema, field, view.entity, items || []), [desk.schema, field, view.entity, items])
  const shown = new Set(visible.map(n => n.path))
  const names = labels()
  const label = (v: string) => !v ? tr('未分组') : field === 'status' && Object.hasOwn(names, v) ? names[v] : v
  const moves = useMemo(() => new Map(items?.map(item => {
    const rule = propertyRuleFor(desk.schema, field, item.entity, item.path)
    return [item, columns.filter(c => canMove(rule, item.value, c.value))]
  })), [columns, items, desk.schema, field])
  const dragging = items?.find(i => i.path === moving)
  function resetDrag() { setMoving(''); setOver('') }
  const disabled = busy || !!query.error || query.isPlaceholderData
  function create(value: string) {
    raise(false)
    const relation = parents.relations.get(parent)
    const folder = view.folder ? view.folder + '/' : relation ? parent.slice(0, parent.lastIndexOf('/') + 1) : ''
    desk.newNote(folder, relation ? {from: parent} : {}, {
      entity: view.entity, values: {[field]: value}, title: tr('新建 · {0}', label(value)), relation, reverse: !!relation,
    })
  }
  function expand() {
    change({...sheet, rect: sheet.restore || centered(walk, true), restore: sheet.restore ? undefined : sheet.rect})
  }
  useEffect(() => {
    function outside(e: PointerEvent) { if (!root.current?.contains(e.target as Node)) raise(false) }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [])
  async function move(item: BoardItem, next: string) {
    resetDrag()
    if (disabled || item.value === next) return
    setIssue(''); setNotice(''); setBusy(true)
    const draft = desk.drafts.get(item.path)
    const release = draft.subscribe(() => {})
    try {
      if (draft.pending()) throw Error(tr('请先在源卡片中处理未保存的修改或冲突'))
      await draft.load()
      if (!root.current) return
      const {doc, loadError} = draft.snapshot()
      if (loadError || !doc) throw Error(loadError || tr('无法读取笔记'))
      if (draft.pending()) throw Error(tr('请先在源卡片中处理未保存的修改或冲突'))
      if (doc.entity && doc.entity !== item.entity) throw Error(tr('属性已变化，请刷新看板后重试'))
      const content = boardEdit(desk.schema, item, field, next, doc.content)
      draft.replace(content)
      await draft.save()
      const after = draft.snapshot()
      if (after.conflict) throw Error(tr('笔记已被其他程序修改，请打开笔记处理冲突'))
      if (after.error) {
        if (after.doc?.content === content) draft.discard()
        throw Error(after.error)
      }
      setNotice(constrained && !all ? tr('已移至「{0}」，结果按原筛选更新', label(next)) : tr('已移至「{0}」', label(next)))
      await query.refetch()
    } catch (e) {
      setIssue(errorText(e))
      void query.refetch()
    } finally { release(); setBusy(false) }
  }
  async function saveLayout() {
    setBusy(true); setIssue(''); setNotice('')
    try {
      const asList = view.layout === 'kanban' && view.group_by === field
      await saveSharedView(desk.root, {...view, layout: asList ? 'list' : 'kanban', group_by: field})
      desk.refresh()
      setNotice(asList ? tr('默认以列表打开') : tr('默认以看板打开'))
    } catch (e) { setIssue(errorText(e)) } finally { setBusy(false) }
  }
  const pin = sheet.pinned ? tr('取消固定看板') : tr('固定到当前工作组')
  return <article ref={root} className="walk-card kanban-sheet" style={frame.style} data-active={raised}
    aria-label={tr('看板 · {0}', view.name)} onPointerDownCapture={() => raise(true)} onFocusCapture={() => raise(true)}>
    <div className="card-handle" onPointerDown={e => frame.down(e)} {...frame.bind}
      onDoubleClick={e => { if (!(e.target as Element).closest('button')) expand() }}>
      <Icon name="kanban" /><h2>{view.name}</h2><small>{visible.length}</small>
      <button className="icon-button" title={pin} aria-label={pin} aria-pressed={sheet.pinned}
        onClick={() => change({...sheet, pinned: !sheet.pinned})}><Icon name="pin" /></button>
      <button className="icon-button" aria-label={tr('刷新看板')} title={tr('刷新看板')} onClick={() => { setIssue(''); setNotice(''); void query.refetch() }}><Icon name="refresh" /></button>
      <button className="icon-button" aria-label={tr('切换看板大小')} onClick={expand}><Icon name={sheet.restore ? 'shrink' : 'expand'} /></button>
      <button className="icon-button close-card" aria-label={tr('关闭看板')} onClick={() => change(null)}><Icon name="close" /></button>
    </div>
    <div className="kb-controls">
      <select aria-label={tr('分组字段')} value={field} disabled={busy} onChange={e => {
        setAll(false); setParent(''); setIssue(''); setNotice(''); change({...sheet, field: e.target.value})
      }}>{options.map(k => <option key={k} value={k}>{tr('按{0}分组', fieldName(k))}</option>)}</select>
      {constrained && <button aria-pressed={all} onClick={() => { setAll(!all); setNotice('') }}>{field === 'status' ? tr('全部状态') : tr('全部取值')}</button>}
      {(parents.names.size > 0 || parent) && <select aria-label={tr('按归属筛选')} value={parent} onChange={e => setParent(e.target.value)}>
        <option value="">{tr('全部归属')}</option>
        {parent && !parents.names.has(parent) && <option value={parent}>{parent}</option>}
        {[...parents.names].map(([path,title]) => <option key={path} value={path} title={path}>{title}</option>)}
      </select>}
      <input type="search" aria-label={tr('筛选看板')} placeholder={tr('筛选看板')} value={search} onChange={e => setSearch(e.target.value)} />
      <button disabled={busy} onClick={() => void saveLayout()} title={tr('写入共享视图配置')}>
        {view.layout === 'kanban' && view.group_by === field ? tr('默认用列表') : tr('设为默认看板')}
      </button>
    </div>
    {query.error || issue ? <div role="alert" className="kb-error">{issue || errorText(query.error)}</div> :
      notice && <div className="kb-notice" role="status">{notice}</div>}
    <div className="kb-lanes" aria-busy={busy || query.isFetching}>
      {columns.map(column => {
        const value = column.value, rows = column.items.filter(n => shown.has(n.path))
        const valid = dragging && moves.get(dragging)?.includes(column)
        return <section key={value} data-value={value} aria-label={label(value)} data-over={!!valid && over === value}
          data-blocked={!!dragging && !valid && dragging.value !== value}
          onDragOver={e => { if (dragging) { e.preventDefault(); e.dataTransfer.dropEffect = valid ? 'move' : 'none'; setOver(value) } }}
          onDrop={e => { e.preventDefault(); e.stopPropagation()
            if (valid && e.dataTransfer.getData(dragType) === dragging.path) void move(dragging, value)
            else resetDrag()
          }}>
          <header><i /><strong title={value}>{label(value)}</strong><small>{rows.length}</small>
            {view.entity && column.writable && <button className="icon-button" title={tr('在「{0}」中新建', label(value))} aria-label={tr('在「{0}」中新建', label(value))}
              onClick={() => create(value)}>
              <Icon name="plus" /></button>}
          </header>
          <div className="kb-stack">
            {rows.map(item => {
              const parentPath = parents.byNote.get(item.path)
              const meta = (view.card_fields || ['belongs_to']).map(key => key === 'belongs_to' ? parents.names.get(parentPath || '') :
                item.fields?.[key] && fieldName(key) + ' · ' + item.fields[key]).filter(Boolean)
              const targets = moves.get(item) || []
              return <div className="kb-item" key={item.path} data-moving={moving === item.path} draggable={!disabled && targets.length > 0}
                onDragStart={e => {
                  e.stopPropagation(); e.dataTransfer.setData(dragType, item.path); e.dataTransfer.effectAllowed = 'move'
                  setMoving(item.path)
                }} onDragEnd={resetDrag}>
                <button title={item.path} onClick={() => { raise(false); walk.open(item.path, undefined, {x: sheet.rect.x + sheet.rect.w, y: sheet.rect.y + sheet.rect.h / 2}) }}>
                  <strong>{item.title || item.path}</strong>
                  <small>{meta.length ? meta.join(' · ') : item.path}</small>
                </button>
                {targets.length > 0 && <label className="kb-move"><Icon name="more" />
                  <select aria-label={tr('移动「{0}」', item.title || item.path)} title={tr('移动到其他列')} disabled={disabled}
                    value="" onChange={e => void move(item, e.target.value)}>
                    <option disabled value="">{tr('移至…')}</option>
                    {targets.map(c => <option key={c.value} value={c.value}>{label(c.value)}</option>)}
                  </select></label>}
              </div>
            })}
            {!rows.length && <div className="kb-empty">{dragging && valid ? tr('松开放到这里') : query.isPending ? tr('正在读取视图…') : tr('暂无笔记')}</div>}
          </div>
        </section>
      })}
    </div>
    <CardResizeHandles frame={frame} />
  </article>
}

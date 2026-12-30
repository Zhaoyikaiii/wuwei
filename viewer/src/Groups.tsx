import {useDesk} from './desk'
import {groupSummary} from './HistoryDialog'
import {groupActivity} from './workspaceTerminal'
import type {HerdrInfo, HerdrTerminal} from './api'
import {terminalLabels} from './agentLabels'
import {archiveLimit, archivedGroups, groupColors as colors, groupLabel} from './groupState'
import {TerminalMenu as ContextMenu, type MenuPoint} from './TerminalMenu'
import type {HistoryTab} from './HistoryDialog'
import {tr} from './i18n.ts'
import {formatCombo} from './commands'
import {useView} from './store'
import {useEffect, useLayoutEffect, useRef, useState, type FormEvent} from 'react'
import {Icon} from './Icon'
import {Modal} from './Search'
import {CardPin} from './WalkLayer'
import {nodeColor, type GlobalNode} from './globalTypes'
import type {Group, Walk} from './useWalk'

export type GroupAction = {type: 'new'} | {type: 'edit' | 'delete'; groupId: string} | {type: 'transfer'; path?: string}
interface GroupProps { walk: Walk; cards: Map<string, GlobalNode> }

function GroupNotes({walk, cards, close}: GroupProps & {close: () => void}) {
  const pinned = walk.items.filter((c) => c.pinned).length, unpinned = walk.items.length - pinned
  const locate = (path: string) => { walk.locate(path); close() }
  return (
    <div className="popover group-notes" id="group-notes" role="group" aria-label={tr('「{0}」组内笔记', groupLabel(walk.group))}>
      <header><strong>{tr('组内笔记')}</strong>{!!walk.items.length && <small>{tr('双击定位')}</small>}</header>
      {!walk.items.length && <p>{tr('这个组还没有打开的笔记')}</p>}
      <ul>
        {walk.items.map((card, i) => {
          const {path, minimized} = card, note = cards.get(path), title = note?.title || path, active = path === walk.active
          return (
            <li key={path} data-active={active} onKeyDown={(e) => {
              if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
              e.preventDefault()
              ;(e.key === 'ArrowDown' ? e.currentTarget.nextElementSibling : e.currentTarget.previousElementSibling)?.querySelector('button')?.focus()
            }}>
              <button className="group-note" autoFocus={active || (!walk.active && i === 0)} aria-current={active || undefined}
                title={title === path ? path : title + '\n' + path}
                onClick={(e) => (!e.detail ? locate(path) : e.currentTarget.focus({preventScroll: true}))} onDoubleClick={() => locate(path)}>
                <i className="note-dot" style={{background: note ? nodeColor(note) : 'var(--aui-muted)'}} />
                <span>{title}</span>
                {active ? <small>{tr('当前')}</small> : minimized && <small>Dock</small>}
              </button>
              <CardPin walk={walk} card={card} title={title} />
              <button className="icon-button group-note-close" aria-label={tr('关闭 {0}', title)} title={tr('关闭卡片')} onClick={(e) => {
                const row = e.currentTarget.parentElement!, next = row.nextElementSibling ?? row.previousElementSibling
                walk.close(path)
                if (next) next.querySelector('button')?.focus({preventScroll: true}); else close()
              }}><Icon name="close" /></button>
            </li>
          )
        })}
      </ul>
      {!!walk.items.length && (
        <footer>
          <button className="text-button" disabled={!unpinned}
            title={unpinned ? tr('关闭本组中未固定的 {0} 张卡片，保留笔记文件', unpinned) : tr('本组笔记已全部固定')}
            onClick={() => { walk.closeUnpinned(); close() }}>{tr('关闭未固定的笔记（{0}）', unpinned)}</button>
          <small>{tr('已固定 {0} 篇', pinned)}</small>
        </footer>
      )}
    </div>
  )
}

export function GroupBar({walk, inWorkspace, live, background, cards, show, history, saveSnapshot, expanded, setExpanded, onDropTerminal}: GroupProps & {
  inWorkspace: boolean
  history: (tab: HistoryTab) => void
  saveSnapshot: (group: Group) => void
  live: HerdrInfo | null
  background: HerdrTerminal[]
  show: (action: GroupAction) => void; expanded: boolean; setExpanded: (open: boolean) => void
  onDropTerminal?: (address: string, targetGroupId: string, sourceGroupId?: string) => void
}) {
  const {groups, group} = walk, list = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null)
  const desk = useDesk()
  const data = groupActivity(background)
  const activity = groupActivity(live?.terminals || [])
  const labels = {...terminalLabels(), done: tr('已完成')}
  const [overflow, setOverflow] = useState(false)
  const [dragOverId, setDragOverId] = useState<string | null>(null)
  const [menu, setMenu] = useState<(MenuPoint & {id: string}) | null>(null)
  const target = groups.find(g => g.id === menu?.id)
  const settingsHint = tr('右键查看工作组操作，双击打开设置')
  const archived = menu ? archivedGroups(walk.allGroups) : []
  const unpinned = target?.walk.items.filter(c => !c.pinned).length || 0
  const openHistory = (tab: HistoryTab) => {
    if (target && tab !== 'archives' && tab !== 'portable') walk.selectGroup(target.id)
    history(tab)
  }
  const leaderKey = useView(s => s.leaderKey)
  const selectGroup = (id: string) => { setExpanded(false); walk.selectGroup(id) }
  const closeNotes = () => { setExpanded(false); trigger.current?.focus({preventScroll: true}) }

  useLayoutEffect(() => {
    const el = list.current!, heading = el.closest('.workspace-heading')!
    const align = () => {
      if (expanded && trigger.current) el.parentElement!.style.setProperty('--group-left', trigger.current.getBoundingClientRect().left - heading.getBoundingClientRect().left + 'px')
    }
    const measure = () => {
      setOverflow(el.scrollWidth > el.clientWidth + 1)
      trigger.current?.parentElement?.scrollIntoView({inline: 'nearest', block: 'nearest'})
      align()
    }
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el); ro.observe(heading); el.addEventListener('scroll', align)
    return () => { ro.disconnect(); el.removeEventListener('scroll', align) }
  }, [group.id, group.name, groups.length, walk.items.length, expanded])

  return (
    <nav className="group-bar" aria-label={tr('工作组')}
      onKeyDown={(e) => { if (expanded && e.key === 'Escape') { e.preventDefault(); closeNotes() } }}
      onBlur={(e) => { if (expanded && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setExpanded(false) }}>
      {inWorkspace && <h2 className="group-heading">{tr('工作组')}</h2>}
      <div className="group-tabs" ref={list}
        onWheel={(e) => { if (!e.deltaX && !e.ctrlKey && !e.metaKey && e.currentTarget.scrollWidth > e.currentTarget.clientWidth) e.currentTarget.scrollLeft += e.deltaY }}
        onKeyDown={(e) => {
          const vertical = inWorkspace && getComputedStyle(e.currentTarget).flexDirection === 'column'
          const key = vertical ? ({ArrowDown: 'ArrowRight', ArrowUp: 'ArrowLeft'}[e.key] ?? e.key) : e.key
          if (e.metaKey || e.altKey || e.ctrlKey || e.shiftKey || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return
          e.preventDefault()
          const i = groups.indexOf(group)
          const next = key === 'Home' ? 0 : key === 'End' ? groups.length - 1 : (i + (key === 'ArrowRight' ? 1 : -1) + groups.length) % groups.length
          selectGroup(groups[next].id)
          list.current!.querySelectorAll<HTMLButtonElement>('.group-select')[next]?.focus()
        }}>
        {groups.map((item, i) => {
          const current = item.id === group.id, total = item.walk.items.length
          const state = (current ? activity : data)?.get(item.id)
          const hint = state ? labels[state] + ' · ' + settingsHint : settingsHint
          const edit = () => show({type: 'edit', groupId: item.id})
          const hasTerminalDrag = (types: readonly string[]) => types.includes('application/x-wuwei-terminal')
          return (
            <div className="group-tab" key={item.id} data-group-id={item.id} data-current={current}
              data-drop-target={dragOverId === item.id || undefined}
              onDragOver={(e) => {
                if (!onDropTerminal || !hasTerminalDrag(e.dataTransfer.types)) return
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                if (dragOverId !== item.id) setDragOverId(item.id)
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null) && dragOverId === item.id) setDragOverId(null)
              }}
              onDrop={(e) => {
                setDragOverId(null)
                const address = e.dataTransfer.getData('application/x-wuwei-terminal')
                if (!address || !onDropTerminal) return
                e.preventDefault()
                const sourceGroup = e.dataTransfer.getData('application/x-wuwei-terminal-group') || undefined
                onDropTerminal(address, item.id, sourceGroup)
              }}>
              <button className="group-select" ref={current ? trigger : undefined}
                aria-label={current ? tr('查看「{0}」组内笔记', groupLabel(item)) : tr('切换到工作组「{0}」', groupLabel(item))}
                aria-current={current} aria-expanded={current ? expanded : undefined} aria-controls={current && expanded ? 'group-notes' : undefined}
                title={tr('{0} · {1} 张卡片{2}', groupLabel(item), total, (current ? tr(' · 查看组内笔记') : i < 9 ? ' · ' + formatCombo(`Alt+Digit${i + 1}`, leaderKey) : '')) + '\n' + hint}
                aria-description={hint} aria-keyshortcuts="Shift+F10"
                onContextMenu={e => {
                  e.preventDefault()
                  setExpanded(false)
                  e.currentTarget.focus({preventScroll: true})
                  setMenu({id: item.id, x: e.clientX, y: e.clientY})
                }}
                onKeyDown={e => {
                  if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return
                  e.preventDefault()
                  const r = e.currentTarget.getBoundingClientRect()
                  setExpanded(false)
                  setMenu({id: item.id, x: r.left, y: r.bottom + 4})
                }}
                onClick={() => (current ? setExpanded(!expanded) : selectGroup(item.id))} onDoubleClick={edit}>
                <span>{groupLabel(item)}</span>
                {inWorkspace && total > 0 && !state && !item.plan && <small className="group-count ui-meta">{total}</small>}
                {item.plan?.archived ? <small>{tr('清单已锁定')}</small> : !!item.plan?.tasks.length &&
                  <small>{item.plan.tasks.filter(t => t.done).length}/{item.plan.tasks.length}</small>}
                {state && <small data-activity={state}>{labels[state]}</small>}
              </button>
            </div>
          )
        })}
      </div>
      <button type="button" className="icon-button group-add-btn" aria-label={tr('新建工作组')} title={tr('新建工作组')}
        onClick={() => { setExpanded(false); show({type: 'new'}) }}>
        <Icon name="plus" />
      </button>
      {expanded && <GroupNotes walk={walk} cards={cards} close={closeNotes} />}
      {menu && target && <ContextMenu point={menu} dismiss={setMenu} label={groupLabel(target)} actions={[
        {label: tr('工作组设置'), icon: 'settings', run: () => show({type: 'edit', groupId: target.id})},
        {label: tr('以此为模板新建'), icon: 'plus', run: () => walk.fromTemplate(target.id),
          hint: tr('复制笔记布局，重置任务，不带入终端或启动授权')},
        {label: tr('工作组任务'), icon: 'list', run: () => openHistory('tasks')},
        {label: tr('最近关闭'), icon: 'clock', divider: true, run: () => openHistory('closed')},
        {label: tr('保存工作区快照'), icon: 'layoutGrid', run: () => saveSnapshot(target)},
        {label: tr('恢复工作区快照'), icon: 'undo', run: () => openHistory('snapshots')},
        {label: tr('关闭未固定卡片（{0}）', unpinned), icon: 'close', divider: true, disabled: !unpinned,
          hint: tr('关闭本组中未固定的卡片，保留笔记文件'), run: () => walk.closeUnpinned(target.id)},
        {label: tr('归档工作组'), icon: 'folder', divider: true, run: () => walk.archiveGroup(target.id),
          detail: archived.length >= archiveLimit ? tr('归档后将移出最早的记录「{0}」', groupLabel(archived[archived.length - 1])) : undefined,
          hint: archived.length >= archiveLimit ? tr('归档后将移出最早的记录「{0}」', groupLabel(archived[archived.length - 1])) : tr('隐藏工作组，保留卡片和任务')},
        {label: tr('生成总结并归档…'), icon: 'list', run: () => desk.saveAINote({
          ...groupSummary(target, cards, background), title: tr('保存总结后归档工作组'), onSaved: () => walk.archiveGroup(target.id),
        })},
        {label: tr('已归档工作组（{0}）', archived.length), icon: 'folderOpen', run: () => openHistory('archives')},
        {label: tr('跨设备工作区'), icon: 'link', run: () => openHistory('portable')},
        {label: tr('永久删除工作组'), icon: 'trash', danger: true, divider: true, disabled: groups.length < 2,
          run: () => show({type: 'delete', groupId: target.id})},
      ]} />}
      {(overflow || (inWorkspace && groups.length > 1)) && (
        <label className="icon-button group-jump" data-overflow={overflow} title={tr('所有工作组')}>
          <Icon name="down" />
          <select aria-label={tr('所有工作组')} value={group.id} onChange={(e) => selectGroup(e.target.value)}>
            {groups.map((g) => <option key={g.id} value={g.id}>{groupLabel(g)} · {g.walk.items.length}</option>)}
          </select>
        </label>
      )}
      <button type="button" className="icon-button workspace-history-button"
        aria-label={tr('工作区历史')} title={tr('工作区历史 · 右键查看当前工作组操作')} onClick={() => history('opened')}
        onContextMenu={e => {
          e.preventDefault()
          setExpanded(false)
          e.currentTarget.focus({preventScroll: true})
          const r = e.currentTarget.getBoundingClientRect()
          setMenu({id: group.id, x: r.right - 224, y: r.bottom + 4})
        }}>
        <Icon name="clock" />
      </button>
    </nav>
  )
}

type GroupDialogProps = GroupProps & {action: GroupAction; close: () => void}

export function GroupDialog(props: GroupDialogProps) {
  const {action, walk, close} = props
  const [sourceId] = useState('groupId' in action ? action.groupId : walk.group.id)
  const group = walk.allGroups.find(g => g.id === sourceId)
  useEffect(() => { if (!group) close() }, [group, close])
  return group ? <GroupForm {...props} group={group} /> : null
}

function GroupForm({action, walk, group, cards, close}: GroupDialogProps & {group: Group}) {
  const {groups} = walk, {items} = group.walk, others = groups.filter((g) => g.id !== group.id)
  const [mode, setMode] = useState<GroupAction['type']>(action.type)
  const editing = mode === 'edit', removing = mode === 'delete'
  const [target, setTarget] = useState(others[0]?.id || '')
  const [name, setName] = useState(editing ? groupLabel(group) : '')
  const [color, setColor] = useState(editing ? group.color : groups.length % colors.length)
  const [paths, setPaths] = useState(() => new Set(action.type === 'transfer' && action.path ? [action.path] : []))
  const [copy, setCopy] = useState(false)
  const creating = mode === 'new' || (mode === 'transfer' && !target)
  const nameInput = useRef<HTMLInputElement>(null)
  useEffect(() => { nameInput.current?.focus(); nameInput.current?.select() }, [editing, creating])

  const trimmed = name.trim()
  const issue = !creating && !editing ? '' : Array.from(trimmed).length > 32 ? tr('名称最多 32 个字')
    : walk.allGroups.some((g) => (!editing || g.id !== group.id) && (groupLabel(g) === trimmed || g.name === trimmed)) ? tr('这个名称已在使用，请换一个。') : ''
  const disabled = !removing && (((creating || editing) && (!trimmed || !!issue)) || (mode === 'transfer' && !paths.size))
  const title = removing ? tr('删除工作组') : editing ? tr('工作组设置') : creating ? tr('新建工作组') : tr('整理卡片')
  const submitLabel = removing ? tr('删除工作组') : editing ? tr('保存') : creating ? (paths.size ? (copy ? tr('创建并复制') : tr('创建并移动')) : tr('创建并切换')) : copy ? tr('复制并切换') : tr('移动并切换')
  const chosen = items.filter((c) => paths.has(c.path)).map((c) => c.path)

  const [failure, setFailure] = useState('')
  function submit(e: FormEvent) {
    e.preventDefault()
    if (disabled) return
    if (removing) {
      try { walk.removeGroup(group) }
      catch { setFailure(tr('本机无法保存恢复副本，工作组尚未删除')); return }
    }
    else if (editing) walk.editGroup(group.id, trimmed === groupLabel(group) ? group.name : trimmed, color)
    else if (creating) walk.createGroup(trimmed, color, chosen, copy, group.id)
    else walk.transfer(chosen, target, copy, group.id)
    close()
  }
  return (
    <Modal title={title} close={close} className="group-modal">
      <form onSubmit={submit} onKeyDown={(e) => { if (e.key === 'Enter' && e.nativeEvent.isComposing) e.preventDefault() }}>
        <div className="modal-head"><h2>{title}</h2><button type="button" className="icon-button" aria-label={tr('关闭')} onClick={close}><Icon name="close" /></button></div>
        {removing ? (<>
          <p className="group-warning">{tr('移除「{0}」的 {1} 张卡片、任务和快照。笔记文件保留，本机可在归档页撤销最近一次删除。', groupLabel(group), items.length)}</p>
          {failure && <p role="alert">{failure}</p>}
        </>) : (
          <>
            {mode === 'transfer' && others.length > 0 && (
              <label className="group-target">{tr('目标工作组')}
                <select value={target} onChange={(e) => setTarget(e.target.value)}>
                  {others.map((g) => <option key={g.id} value={g.id}>{groupLabel(g)}</option>)}
                  <option value="">{tr('＋ 新建工作组')}</option>
                </select>
              </label>
            )}
            {(creating || editing) && (
              <>
                <label className="path-field">{tr('工作组名称')}
                  <input ref={nameInput} aria-label={tr('工作组名称')} placeholder={tr('例如，版本发布')} value={name} onChange={(e) => setName(e.target.value)} aria-invalid={!!issue} />
                  {issue && <span className="inline-error" role="alert">{issue}</span>}
                </label>
                <div role="group" aria-label={tr('工作组颜色')} className="group-colors">
                  {colors.map(([label, hex], i) => (
                    <button key={hex} type="button" aria-label={tr(label)} title={tr(label)} aria-pressed={color === i} style={{background: hex}} onClick={() => setColor(i)}>
                      {color === i && <Icon name="check" />}
                    </button>
                  ))}
                </div>
              </>
            )}
            {editing && items.length > 0 && (
              <button type="button" className="group-organize" onClick={() => { setMode('transfer'); setName(''); setColor(groups.length % colors.length) }}>
                {tr('整理卡片')}<span>{tr('{0} 张', items.length)}</span><Icon name="right" />
              </button>
            )}
            {!editing && items.length > 0 && (
              <section className="group-cards">
                <header>
                  <span>{mode === 'new' ? tr('带入卡片') : tr('选择卡片')} <small>{paths.size} / {items.length}</small></span>
                  <button type="button" className="text-button" onClick={() => setPaths(new Set(paths.size === items.length ? [] : items.map((c) => c.path)))}>
                    {paths.size === items.length ? tr('取消全选') : tr('全选')}
                  </button>
                </header>
                <div className="group-checklist">
                  {items.map(({path, minimized}) => (
                    <label key={path} title={path}>
                      <input type="checkbox" checked={paths.has(path)} onChange={(e) => { const next = new Set(paths); e.target.checked ? next.add(path) : next.delete(path); setPaths(next) }} />
                      <span>{cards.get(path)?.title || path.split('/').at(-1)}</span>
                      {minimized && <small>Dock</small>}
                    </label>
                  ))}
                </div>
                {paths.size > 0 && (
                  <label className="group-copy"><input type="checkbox" checked={copy} onChange={(e) => setCopy(e.target.checked)} /><span>{tr('同时保留在「{0}」', groupLabel(group))}</span></label>
                )}
              </section>
            )}
          </>
        )}
        <div className="modal-actions">
          {editing && others.length > 0 && <button className="text-button group-remove" type="button" onClick={() => setMode('delete')}>{tr('删除工作组')}</button>}
          <button type="button" className="plain-button" onClick={() => (removing && action.type !== 'delete' ? setMode('edit') : close())}>{tr('取消')}</button>
          <button className="primary-button" disabled={disabled} data-danger={removing}>{submitLabel}</button>
        </div>
      </form>
    </Modal>
  )
}

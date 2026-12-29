import {useState} from 'react'
import {terminalName, displayIdentity} from '../agentLabels'
import {groupLabel} from '../groupState'
import {tr} from '../i18n'
import {inboxKey, type InboxRow} from '../inboxModel'
import {looksLikePath} from '../pathLabel'
import {sessionOffline, useBotMachine} from '../machineBot'
import {executionStep} from '../HerdrActivity'
import {useExecution} from '../PersonalExecution'
import type {Walk} from '../useWalk'
import type {Board} from '../WalkLayer'
import {useDismissedSessions} from './dismissedSessions'
import {sessionBadge} from './agentFeed'
import type {BoardTracking} from '../api'
import type {WorkItem} from '../projectTasks'
import {useProjects} from '../ProjectControls'

export type ProjectSpace = {
  walk: Walk
  board?: Board
  enter: (group: string, note?: string, session?: InboxRow) => void
  manage: () => void
  launch: () => void
  inspect?: (row: InboxRow) => void
}

function belongsHere(row: InboxRow) {
  return row.current_vault || (!row.terminal.vault && !row.terminal.group_id)
}

export function matchTaskSessions(tasks: WorkItem[], rows: InboxRow[]) {
  const identity = (machine: string | undefined, address: string, created?: number) =>
    JSON.stringify([machine || 'local', address, created])
  const index = new Map(rows.filter(belongsHere).map(r =>
    [identity(r.terminal.machine, r.terminal.address, r.created_ms), r]))
  const linked = new Map<BoardTracking, InboxRow>()
  const taskPaths = new Map<InboxRow, string>()
  for (const task of tasks) for (const link of task.links) {
    if (link.stale || !link.created_ms) continue
    const row = index.get(identity(link.machine, link.agent_id, link.created_ms))
    if (!row) continue
    linked.set(link, row)
    taskPaths.set(row, task.item.path)
  }
  return {linked, taskPaths}
}

export function sessionGroup(row: InboxRow, walk: Walk) {
  return row.current_vault ? walk.groups.find(group => group.id === row.terminal.group_id) : undefined
}

export function taskGroup(walk: Walk, path: string) {
  return walk.group.walk.items.some(c => c.path === path) ? walk.group
    : walk.groups.find(g => g.walk.items.some(c => c.path === path))
}

function activity(row: InboxRow) {
  const message = row.message?.trim()
  return message && !looksLikePath(message) ? displayIdentity(message) : ''
}

export function ProjectActivity({row, stale}: {row: InboxRow; stale: boolean}) {
  const {hosts} = useBotMachine()
  const message = activity(row)
  const live = !message && !stale && sessionBadge(row).live && !sessionOffline(row, hosts)
  const {data} = useExecution(row.terminal.address, {session: inboxKey(row.terminal), live})
  const same = live && data && data.created_ms === row.created_ms &&
    (!data.pid || !row.terminal.pid || data.pid === row.terminal.pid)
  const step = message || (same ? displayIdentity(executionStep(data) ?? '') : '')
  return step ? <span className="project-activity" title={step}>{step}</span> : null
}

export function ProjectStatus({row, stale}: {row: InboxRow; stale: boolean}) {
  const {hosts} = useBotMachine()
  const badge = sessionBadge(row)
  const offline = stale || sessionOffline(row, hosts)
  return <span className="ps-state" data-warn={row.filter === 'attention' || offline}>
    {badge.live && !offline && <i className="agent-running" />}{offline ? tr('离线') : badge.label}
  </span>
}

export function ProjectSessions({rows, tasks, space, inspect, stale, pending, search, scoped}: {
  rows: InboxRow[]; tasks: Map<InboxRow, string[]>; space: ProjectSpace; inspect: (row: InboxRow) => void
  stale: boolean; pending: boolean; search: string; scoped: boolean
}) {
  const [expanded,setExpanded] = useState(false)
  const taskPaths = useProjects()?.taskPaths
  const dismissed = useDismissedSessions()
  const needle = search.trim().toLowerCase()
  const visible = rows.filter(r => belongsHere(r) && !dismissed.has(inboxKey(r.terminal)) && (!scoped || tasks.has(r)) &&
    [terminalName(r.terminal), r.terminal.address, r.terminal.machine, r.message, sessionGroup(r, space.walk)?.name, ...tasks.get(r) ?? []]
      .join(' ').toLowerCase().includes(needle))
  return <section className="ps-list" aria-label={tr('Herdr 会话')}>
    <style>{styles}</style>
    <div className="ps-heading">
      <h2>{tr('Herdr 会话')}</h2>
      <span className="ui-meta">{visible.length}</span>
    </div>
    {stale ? <p role="alert">{tr('无法读取 Herdr 终端')}</p> : pending ? <p role="status">{tr('正在读取终端…')}</p> :
      !visible.length && <p role="status">{needle || scoped ? tr('没有匹配的会话') : tr('暂无 Herdr 会话')}</p>}
    {visible.slice(0, expanded ? undefined : 5).map(r => {
      const t = r.terminal, path = taskPaths?.get(r)
      const group = sessionGroup(r, space.walk) ?? (path && !t.group_id ? taskGroup(space.walk, path) : undefined)
      return <div key={inboxKey(t)} className="ps-row">
        <button type="button" className="ps-open" onClick={() => inspect(r)}>
          <strong>{terminalName(t)}</strong>
          <span className="ps-task">{tasks.get(r)?.join(' · ') || tr('未关联任务')}</span>
          <span className="ps-action">{activity(r) || <code>{t.machine || tr('本机')}</code>}</span>
          <ProjectStatus row={r} stale={stale}/>
        </button>
        {!group && path && !t.group_id && <button type="button" className="ps-workspace"
          onClick={() => space.enter(space.walk.group.id, path, r)}>{tr('进入工作区')} ↗</button>}
        {group && <button type="button" className="ps-workspace" title={groupLabel(group)}
          onClick={() => space.enter(group.id, path, r)}>{groupLabel(group)} ↗</button>}
      </div>
    })}
    {visible.length > 5 && <button type="button" className="text-button ps-more" aria-expanded={expanded}
      onClick={() => setExpanded(!expanded)}>{expanded ? tr('收起') : tr('展开全部')}</button>}
  </section>
}

const styles = `
.project-hub[data-board=true] .ps-list { max-width:none }
.ps-list { margin-top:var(--aui-gutter); padding-bottom:var(--aui-gutter) }
.ps-heading,.ps-row { display:flex; align-items:center; gap:10px; min-width:0 }
.ps-heading { margin-bottom:8px; padding-bottom:8px; }
.ps-heading h2 { font-size:var(--aui-text-sm); font-weight:500; color:var(--aui-ink) }
.ps-row { padding:0 8px; border-radius:var(--aui-radius) }
.ps-row + .ps-row { margin-top:6px }
.ps-row:is(:hover,:focus-within) { background:var(--aui-row-hover) }
.ps-open { flex:1; min-width:0; display:grid; grid-template-columns:22% 20% 1fr auto; align-items:center; gap:12px; min-height:42px; text-align:left; font-size:var(--aui-text-sm) }
.ps-open strong { font-weight:500; color:var(--aui-ink) }
.ps-task,.ps-open strong,.ps-workspace { overflow:hidden; white-space:nowrap; text-overflow:ellipsis }
.ps-task { color:var(--aui-muted) }
.ps-action { color:var(--aui-muted); overflow-wrap:anywhere; padding-block:6px; line-height:1.45 }
.ps-workspace { width:clamp(72px,16cqi,148px); color:var(--aui-muted); font-size:var(--aui-text-xs); text-align:right; min-height:34px }
.ps-workspace:hover { color:var(--aui-ink) }
.ps-more { margin-top:8px }
@container (max-width:620px) {
  .ps-open { grid-template-columns:1fr auto; padding:10px 0; gap:4px }
  .ps-open .ps-state { grid-area:1/2 }
  .ps-task,.ps-action { grid-column:1/-1; font-size:var(--aui-text-xs); padding:0 }
}
`

import type {BoardTracking, ProjectFeed, ProjectTask} from './api'
import {classify} from './briefing'
import {boardStage, groupTracking} from './KanbanTask'
import type {Schema} from './vault'
import {tr} from './i18n'

type Phase = ReturnType<typeof classify>['section'] | '待办' | '等待前置' | '异常退出'
export type WorkItem = {
  item: ProjectTask; links: BoardTracking[]; link?: BoardTracking
  phase: Phase; waiting: boolean; project: string
}

export function projectItems(schema: Schema, feed?: ProjectFeed): WorkItem[] {
  const links = groupTracking(feed?.links)
  const tasks = feed?.tasks ?? []
  const done = new Set(tasks.filter(t => t.value === 'done').map(t => t.path))
  return tasks.map(item => {
    const rows = links.get(item.path) ?? []
    const waiting = !!item.unresolved || !!item.dependencies?.some(d => !done.has(d))
    const {link, section} = classify(item, rows, schema)
    const failed = rows.find(l => !l.stale && (l.failed || l.state === 'error'))
    const phase: Phase = item.value === 'done' ? '已完成' : failed ? '异常退出' :
      section === '等待授权' || section === '需要处理' ? section : waiting ? '等待前置' :
        !rows.length && item.value === 'todo' ? '待办' : section
    return {item, links: rows, link:failed ?? link, phase, waiting, project:item.project ?? ''}
  })
}

type Reason = '已完成' | '待验收' | '异常退出' | '长时间受阻' | '前置已完成' | '提醒到期' | '等待授权'
type Observation = {path: string; phase: Phase; since: number; waiting: boolean; warned?: boolean}
export type Reminder = {path: string; at: number; reason: Reason; read?: boolean}
export type TaskLog = {seen: Observation[]; reminders: Reminder[]; later: Record<string, number>; quiet: boolean}
export const emptyTaskLog = (): TaskLog => ({seen:[], reminders:[], later:{}, quiet:false})
export const taskLogKey = (root: string) => 'wuwei.project.v1.' + root
const reasons = new Set<Reason>(['已完成','待验收','异常退出','长时间受阻','前置已完成','提醒到期','等待授权'])

export function readTaskLog(root: string): TaskLog {
  try {
    const log: TaskLog = JSON.parse(localStorage.getItem(taskLogKey(root)) ?? 'null')
    if (Array.isArray(log?.seen) && log.seen.every(s => typeof s.path === 'string' && Number.isFinite(s.since)) &&
        Array.isArray(log.reminders) && log.reminders.every(r => typeof r.path === 'string' && reasons.has(r.reason) && Number.isFinite(r.at)) &&
        log.later && Object.values(log.later).every(Number.isFinite)) return log
  } catch { /* Keep working in memory when storage is unavailable. */ }
  return emptyTaskLog()
}

export const blockDelay = 30 * 60 * 1000

function mutedFor(phase:Phase, links:BoardTracking[], muted:Set<string>) {
  if (!muted.size) return false
  // A quiet workgroup must not swallow a different session's request.
  const relevant = links.filter(l=>{
    if (l.stale) return false
    if (phase==='等待授权') return l.state==='permission'
    if (phase==='异常退出') return l.failed || l.state==='error'
    if (phase==='需要处理') return boardStage(l)==='attention'
    return true
  })
  return relevant.length>0 && relevant.every(l=>muted.has(l.agent_id))
}

// Keep the last observation independent of the user's "last viewed" snapshot.
// No titles or message bodies are persisted. Never infer completion from removal.
export function observeTasks(log: TaskLog, items: WorkItem[], now: number, muted = new Set<string>()): TaskLog {
  const before = new Map(log.seen.map(o => [o.path, o]))
  const seen: Observation[] = [], added: Reminder[] = []
  const later: TaskLog['later'] = {}
  const live = new Set<string>()
  let changed = before.size !== items.length
  for (const {item:{path}, phase, waiting, links} of items) {
    live.add(path)
    const prior = before.get(path)
    const same = prior?.phase === phase
    const state: Observation = {path, phase, waiting, since:same ? prior.since : now, warned:same && !!prior.warned}
    seen.push(state)
    const due = log.later[path]
    const paused = due > now
    if (paused && phase !== '已完成') later[path] = due
    const stuck = phase === '需要处理' || phase === '等待授权'
    let reason: Reason | undefined
    if (prior && !same && (phase === '已完成' || phase === '待验收' || phase === '异常退出' || phase === '等待授权')) reason = phase
    if (prior?.waiting && !waiting && (phase === '待办' || (phase === '需要处理' && !links.length))) reason = '前置已完成'
    if (stuck && !state.warned && now - state.since >= blockDelay) {
      reason = '长时间受阻'
      state.warned = true
    }
    if (due && due <= now && phase !== '已完成') reason = '提醒到期'
    if (reason && !paused && (reason === '提醒到期' || !mutedFor(phase,links,muted))) {
      added.push({path, at:now, reason})
    }
    if (!same || prior.waiting !== waiting || !!prior.warned !== !!state.warned || due !== later[path]) changed = true
  }
  if (!changed && !added.length) return log
  const fresh = new Set(added.map(r => r.path))
  const history = log.reminders.filter(r => live.has(r.path)).map(r =>
    !r.read && fresh.has(r.path) ? {...r, read:true} : r)
  return {...log, seen, later, reminders:[...added, ...history].slice(0, 500)}
}

// The inbox may see a request before the task watcher, or on the first
// observation when there is no task reminder. Only deduplicate matching alerts.
export function coversInbox(log: TaskLog, row: WorkItem | undefined, address: string, status: string, banner: number) {
  if (!row || row.phase === '已完成') return false
  if (log.quiet || log.later[row.item.path]) return true
  const link = row.links.find(l=>l.agent_id===address && !l.stale)
  if (!banner || !link) return false
  return log.reminders.some(r=>r.path===row.item.path && r.at===banner && !r.read && (
    (r.reason==='等待授权' && status==='blocked' && link.state==='permission') ||
    (r.reason==='异常退出' && status==='error' && (link.failed || link.state==='error')) ||
    (r.reason==='待验收' && status==='done' && link.state==='done')
  ))
}

export function delayTask(log: TaskLog, path: string, until?: number): TaskLog {
  const later = {...log.later}
  if (until) later[path] = until
  else delete later[path]
  return {...log, later, reminders:log.reminders.map(r => r.path === path ? {...r,read:true} : r)}
}

export function reviewPeriod(weekly: boolean, now: Date) {
  const from = new Date(now)
  from.setHours(0,0,0,0)
  if (weekly) from.setDate(from.getDate() - (from.getDay() + 6) % 7)
  return from.getTime()
}

export function reviewSections(items: WorkItem[], log: TaskLog, from: number, now: number) {
  const activity = new Set(log.reminders.filter(r => r.at >= from && r.at <= now).map(r => r.path))
  const changed = items.filter(t => activity.has(t.item.path) || (t.item.modified && t.item.modified >= from && t.item.modified <= now))
  return [
    {label:tr('已更新且完成'), rows:changed.filter(t => t.phase === '已完成')},
    {label:tr('其他更新'), rows:changed.filter(t => t.phase !== '已完成')},
    {label:tr('当前需处理'), rows:items.filter(t => ['异常退出','等待授权','需要处理','进度未更新','待验收'].includes(t.phase))},
    {label:tr('可开始'), rows:items.filter(t => t.phase === '待办')},
  ]
}

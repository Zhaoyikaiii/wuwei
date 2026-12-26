import type {BoardTracking, BriefingItem} from './api'
import {canMove} from './kanban'
import {boardStage, groupTracking} from './KanbanTask'
import type {BoardItem, BoardMoveRequest} from './mygo'
import {propertyRuleFor} from './queryBuilder'
import type {Schema} from './vault'

const sections = ['等待授权', '需要处理', '进度未更新', '待验收', '进行中', '等待前置', '待核对', '已完成'] as const
type Section = typeof sections[number]
type Task = {item: BriefingItem; link?: BoardTracking; links: BoardTracking[]; section: Section}

// The live inspector can see a finished turn before the next watcher tick.
// Decide whether the column allows a move independently of the cached state.
export function completion(schema: Schema, {entity, path, value, content_hash, waiting}: BriefingItem): BoardMoveRequest | undefined {
  if (waiting) return
  const rule = propertyRuleFor(schema, 'status', entity, path)
  if (!content_hash || !value || !rule?.values?.includes(value) || !canMove(rule, value, 'done')) return
  return {field: 'status', review: true, moves: [{path, entity, from: value, to: 'done', expected_hash: content_hash}]}
}

export function classify(item: BriefingItem, links: BoardTracking[], schema: Schema): Task {
  const task = {item, links}
  const permission = links.find(l => !l.stale && l.state === 'permission')
  if (permission) return {...task, link: permission, section: '等待授权'}
  const blocked = links.find(l => boardStage(l) === 'attention')
  if (blocked) return {...task, link: blocked, section: '需要处理'}
  const stale = links.find(l => l.stale || !l.machine || !l.created_ms)
  if (stale) return {...task, link: stale, section: '进度未更新'}
  const active = links.find(l => boardStage(l) === 'active')
  const link = active ?? links.find(l => boardStage(l) !== 'done') ?? links[0]
  if (item.waiting) return {...task, link, section: '等待前置'}
  if (link && links.every(l => boardStage(l) === 'done') && completion(schema, item)) {
    return {...task, link, section: '待验收'}
  }
  if (item.value === 'blocked') return {...task, link, section: '需要处理'}
  if (active || (!link && item.value === 'in_progress')) return {...task, link, section: '进行中'}
  return {...task, link, section: '待核对'}
}

// Count tasks, not sessions. Keep every linked identity for the review,
// even when only the highest-priority session is surfaced in the list.
export function briefingGroups(schema: Schema, items: BriefingItem[] = [], tracking: BoardTracking[] = []) {
  const links = groupTracking(tracking)
  const groups = new Map(sections.map(section => [section, [] as Task[]]))
  for (const item of items) {
    if (item.entity !== 'task' || item.value === 'done') continue
    const task = classify(item, links.get(item.path) ?? [], schema)
    groups.get(task.section)!.push(task)
  }
  return [...groups].filter(([, rows]) => rows.length)
}

// Persist only a single observation per vault. No task titles, prompts,
// event text or timestamps from the polling cycle go into this comparison.
type Snapshot = Map<string, [Section, string]>
type Groups = ReturnType<typeof briefingGroups>

export function briefingSnapshot(groups: Groups): Snapshot {
  const current: Snapshot = new Map()
  for (const [section, tasks] of groups) {
    for (const {item, links} of tasks) {
      const sessions = links.map(l => JSON.stringify([l.machine, l.agent_id, l.created_ms, l.state,
        l.progress || 0, !!l.failed, !!l.stale, l.sync_status || ''])).sort()
      current.set(item.path, [section, JSON.stringify([item.value, item.content_hash, sessions])])
    }
  }
  return current
}

export function readBriefing(root: string): Snapshot | undefined {
  try {
    const rows = JSON.parse(localStorage.getItem('wuwei.briefing.v1.' + root) ?? 'null')
    if (Array.isArray(rows) && rows.every(row => Array.isArray(row) && typeof row[0] === 'string' &&
      Array.isArray(row[1]) && sections.includes(row[1][0]) && typeof row[1][1] === 'string')) return new Map(rows)
  } catch { /* Private browsing and invalid snapshots start with the full list. */ }
  return undefined
}

export function rememberBriefing(root: string, snapshot: Snapshot) {
  try { localStorage.setItem('wuwei.briefing.v1.' + root, JSON.stringify([...snapshot])) } catch {}
}

export function compareBriefing(groups: Groups, previous?: Snapshot, completed: BoardItem[] = []) {
  const snapshot = briefingSnapshot(groups)
  const changes = new Map<string, Section | '新增' | '有更新'>()
  const all = [...groups]
  if (previous) {
    for (const [path, [section, version]] of snapshot) {
      const old = previous.get(path)
      if (!old) changes.set(path, '新增')
      else if (old[0] !== section) changes.set(path, old[0])
      else if (old[1] !== version) changes.set(path, '有更新')
    }
    const closed: Task[] = []
    for (const item of completed) {
      const old = previous.get(item.path)
      if (old && item.value === 'done' && item.entity === 'task' && !snapshot.has(item.path)) {
        changes.set(item.path, old[0])
        closed.push({item, section: '已完成', links: []})
      }
    }
    if (closed.length) all.push(['已完成', closed])
  }
  return {snapshot, changes, all}
}

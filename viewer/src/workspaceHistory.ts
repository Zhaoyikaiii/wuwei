import {restoreGroup, type Group} from './groupState.ts'
import {closeCards, walkFields} from './walkState.ts'
import type {Camera} from './graphDrawing'
import type {CanvasTerminalCard} from './useCanvasTerminals'

type Recent = {path: string; time: number}
export type Visits = {opened: Recent[]; closed: Recent[]}
export const visitsKey = (root: string) => 'wuwei.visits.v1.' + root
export const snapshotsKey = (root: string, group: string) => 'wuwei.snapshots.v1.' + JSON.stringify([root, group])

export function readVisits(raw: string | null): Visits {
  const value = raw && JSON.parse(raw)
  const entries = (items: Recent[]) => Array.isArray(items)
    ? items.filter(e => typeof e?.path === 'string' && e.path && Number.isFinite(e.time)).slice(0, 60) : []
  return {opened: entries(value?.opened), closed: entries(value?.closed)}
}

// 切组不算关闭。批量关闭时把最后聚焦的笔记排在最前。
export function visitChanges(previous: Group | undefined, group: Group, active: string | null) {
  const same = previous?.id === group.id && previous.walk.root === group.walk.root
  const prior = same ? previous.walk : undefined
  const last = prior?.history[prior.index]
  const opened = active && (last !== active || prior?.items.find(c => c.path === active)?.minimized) ? active : ''
  const closed: string[] = []
  if (prior && prior.items.length > group.walk.items.length) {
    const kept = new Set(group.walk.items.map(c => c.path))
    for (const c of prior.items) if (!kept.has(c.path)) closed.push(c.path)
    if (last && closed.includes(last)) closed.unshift(...closed.splice(closed.indexOf(last), 1))
  }
  return {opened, closed}
}

export function recordVisits(before: Visits, change: ReturnType<typeof visitChanges>, time: number): Visits {
  const {opened, closed} = change
  const rest = (rows: Recent[]) => rows.filter(e => e.path !== opened)
  return {
    opened: opened ? [{path: opened, time}, ...rest(before.opened)].slice(0, 60) : before.opened,
    closed: [...closed.map(path => ({path, time})), ...rest(before.closed).filter(e => !closed.includes(e.path))].slice(0, 60),
  }
}

// A storage event only reaches other windows. Notify the current reader on the same write.
const changed = 'wuwei:visits-changed'
export function subscribeVisits(notify: () => void) {
  window.addEventListener(changed, notify)
  window.addEventListener('storage', notify)
  return () => {
    window.removeEventListener(changed, notify)
    window.removeEventListener('storage', notify)
  }
}

export function visitsSnapshot(root: string) {
  try { return localStorage.getItem(visitsKey(root)) } catch { return null }
}

export function saveVisits(root: string, change: ReturnType<typeof visitChanges>) {
  try {
    const visits = recordVisits(readVisits(visitsSnapshot(root)), change, Date.now())
    localStorage.setItem(visitsKey(root), JSON.stringify(visits))
    window.dispatchEvent(new Event(changed))
  } catch { /* Reading still works without local storage. */ }
}

export type StoredTerminal = Pick<CanvasTerminalCard, 'terminal' | 'machine' | 'title' | 'program' | 'cwd' | 'x' | 'y' | 'w' | 'h' | 'tabGroup' | 'originalRect' | 'minimized' | 'lockedSize'>
export function terminalLayout(items: StoredTerminal[]): StoredTerminal[] {
  return items.map(({terminal, machine, title, program, cwd, x, y, w, h, tabGroup, originalRect, minimized, lockedSize}) =>
    ({terminal, machine, title, program, cwd, x, y, w, h, tabGroup, originalRect, minimized, lockedSize}))
}

export type Snapshot = {name: string; time: number; group: Group; terminals: StoredTerminal[]; active?: string; camera?: Camera; backup?: boolean; notesOnly?: boolean}

// 仅持久化布局和启动目标。会话凭据、终端输入、运行时 ID 和审批模式不随快照保存。
export function encodeSnapshots(items: Snapshot[]) {
  return JSON.stringify(items, ['name', 'time', 'group', 'terminals', 'active', 'camera', 'zoom', 'backup', 'notesOnly',
    'id', 'color', 'walk', 'tiling', 'scope', 'dockCollapsed', 'launch', 'machine', 'cwd', 'command',
    'folder', 'query', 'kind', 'relation', 'connected', 'trail', 'terminal', 'title', 'program', 'originalRect', ...walkFields])
}

export function readSnapshots(root: string, groupId: string, raw: string | null): Snapshot[] {
  if (!raw) return []
  const entries: Snapshot[] = JSON.parse(raw)
  return entries.map(entry => {
    const group = restoreGroup(root, entry.group)
    const {camera, terminals, name, time} = entry
    if (!group || group.id !== groupId || typeof name !== 'string' || !Number.isFinite(time) ||
      (camera && (![camera.x, camera.y, camera.zoom].every(Number.isFinite) || camera.zoom < 0.015 || camera.zoom > 24)) ||
      !Array.isArray(terminals) || terminals.some(t => !t.terminal || ![t.terminal, t.machine, t.title, t.program, t.cwd].every(v => typeof v === 'string') ||
        ![t.x, t.y, t.w, t.h].every(Number.isFinite) || t.w <= 0 || t.h <= 0)) throw new Error('Invalid workspace snapshot')
    return {...entry, group, terminals: terminalLayout(terminals)}
  })
}

export function snapshotGroup(group: Group, saved: Group, missing: Set<string>) {
  const launch = saved.launch && {...saved.launch, yolo: group.launch?.machine === saved.launch.machine && !!group.launch.yolo}
  return {...saved, id: group.id, name: group.name, color: group.color, launch, walk: closeCards(saved.walk, missing)}
}

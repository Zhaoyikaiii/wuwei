import {parseLeaderKey, parseStoredKeybindings, type ShortcutSettings} from './commands.ts'
import {current, readPlan, restoreGroup, restoreGroups, retainGroups, type Group} from './groupState.ts'
import {type Theme} from './theme.ts'
import {sanitizePrefs, type Preferences} from './writingPreferences.ts'
import {encodeSnapshots, readSnapshots, snapshotsKey, type Snapshot} from './workspaceHistory.ts'
import {dissolveSoloTabs, type WalkState} from './walkState.ts'
import type {Camera} from './graphDrawing'
import {tr} from './i18n.ts'

type Settings = ShortcutSettings & {theme: Theme; writing: Pick<Preferences, 'font' | 'family' | 'leading' | 'width'>}
type Layout = Pick<WalkState, 'items' | 'hops'>
type Saved = Layout & {name: string; time: number}
type PortableGroup = Layout & Pick<Group, 'id' | 'name' | 'color' | 'plan' | 'archivedAt' | 'tiling'> & {
  snapshots: Saved[]; camera?: Camera; reading?: {path: string; top: number}[]; active?: string
}
type Portable = {version: number; groups: PortableGroup[]; preferences?: Settings; selected?: string}
export const readingKey = (root: string, id: string) => 'wuwei.reading.v1.' + JSON.stringify([root, id])

function camera(c?: Camera) {
  if (c && [c.x, c.y, c.zoom].every(Number.isFinite) && c.zoom >= 0.015 && c.zoom <= 24) return {x: c.x, y: c.y, zoom: c.zoom}
  return undefined
}

function shareable(path: string) {
  return typeof path === 'string' && !/[\\:\0]/.test(path) && !/\.local\.md$/i.test(path) &&
    path.split('/').every(p => p && p !== '.' && p !== '..' && p.toLowerCase() !== '.local')
}

function layout(walk: Layout): Layout {
  const tabs = new Map<string, string>()
  const items = walk.items.filter(c => shareable(c.path)).map(c => {
    const {path, x, y, w, h, pinned, minimized, lockedSize, originalSize, tabGroup, tabHost} = c
    if (tabGroup && !tabs.has(tabGroup)) tabs.set(tabGroup, 't' + tabs.size)
    return {path, x, y, w, h, pinned, minimized, lockedSize, tabHost, tabGroup: tabGroup && tabs.get(tabGroup),
      originalSize: originalSize && {w: originalSize.w, h: originalSize.h}}
  })
  const paths = new Set(items.map(c => c.path))
  const hops = walk.hops.filter(h => paths.has(h.from) && paths.has(h.to)).map(({from, to}) => ({from, to}))
  return {items, hops}
}

function settings(raw: Settings): Settings {
  const {font, family, width, leading} = sanitizePrefs(raw.writing)
  return {writing: {font, family, width, leading}, theme: raw.theme === 'system' || raw.theme === 'dark' ? raw.theme : 'light',
    leaderKey: parseLeaderKey(raw.leaderKey), keybindings: parseStoredKeybindings(JSON.stringify(raw.keybindings))}
}

export function encodePortable(groups: Group[], storage: Storage, prefs?: Settings, selected?: string, views = storage, live?: {id: string; cam: Camera}) {
  const cameras = JSON.parse(views.getItem('wuwei.camera.v1.' + groups[0].walk.root) || '{}')
  const file: Portable = {version: 1, selected, groups: retainGroups(groups).map(({id, name, color, walk, plan, archivedAt, tiling}) => {
    const snapshots = readSnapshots(walk.root, id, storage.getItem(snapshotsKey(walk.root, id)))
      .filter(s => !s.backup && s.name.trim()).map(s => ({name: s.name, time: s.time, ...layout(s.group.walk)}))
    const notes = layout(walk)
    const paths = new Set(notes.items.map(c => c.path))
    const positions: [string, number][] = JSON.parse(views.getItem(readingKey(walk.root, id)) || '[]')
    const reading = positions.filter(([path, top]) => paths.has(path) && Number.isFinite(top) && top > 0)
      .map(([path, top]) => ({path, top: Math.round(top)}))
    const active = walk.history[walk.index]
    const position = live?.id === id ? live.cam : cameras[id]?.cam
    return {id, name, color, archivedAt, tiling, plan: readPlan(plan), ...notes, snapshots, camera: camera(position), reading, active: paths.has(active) ? active : undefined}
  }), preferences: prefs && settings(prefs)}
  return JSON.stringify(file, null, 2) + '\n'
}

export function decodePortable(root: string, content: string) {
  const file: Portable = JSON.parse(content)
  const base = current(restoreGroups(root)), ids = new Set<string>(), names = new Set<string>()
  const invalid = Error(tr('工作区文件格式无效或版本不受支持'))
  if (file.version !== 1 || !Array.isArray(file.groups) || !file.groups.length) throw invalid
  const groups = file.groups.map(entry => {
    const {id, name, color} = entry
    if (typeof id !== 'string' || !/^[\w.-]{1,128}$/.test(id) || Object.hasOwn(Object.prototype, id) || ids.has(id) || names.has(name)) throw invalid
    ids.add(id); names.add(name)
    function restore(data: Layout) {
      const {items, hops} = layout(data)
      const history = items.map(c => c.path)
      const active = data === entry ? history.indexOf(entry.active || '') : -1
      const group = restoreGroup(root, {...base, id, name, color, tiling: entry.tiling, archivedAt: data === entry ? entry.archivedAt : undefined, walk: {
        root, items, hops, history, index: active >= 0 ? active : items.length - 1, jump: null,
      }})
      if (!group || items.length !== data.items.length || hops.length !== data.hops.length) throw invalid
      return group
    }
    if (entry.snapshots.length > 12) throw invalid
    const snapshots = entry.snapshots.map(s => {
      if (typeof s.name !== 'string' || !s.name.trim() || !Number.isFinite(s.time)) throw invalid
      return {name: s.name, time: s.time, terminals: [], notesOnly: true, group: restore(s)}
    })
    const group = restore(entry)
    group.plan = readPlan(entry.plan)
    const paths = new Set(group.walk.history)
    const reading = (entry.reading || []).filter(r => paths.has(r.path) && Number.isFinite(r.top) && r.top > 0).slice(0, 80)
    return {group, snapshots, camera: camera(entry.camera), reading}
  })
  const active = groups.find(g => !g.group.archivedAt && g.group.id === file.selected) || groups.find(g => !g.group.archivedAt)
  if (!active) throw invalid
  const keep = new Set(retainGroups(groups.map(g => g.group)))
  return {groups: groups.filter(g => keep.has(g.group)), selected: active.group.id,
    preferences: file.preferences && settings(file.preferences)}
}

type Imported = ReturnType<typeof decodePortable>

// Replay only changes made since this device last saw the file. A removal
// wins over a concurrent edit (e.g. a stale tab moving a closed card).
function mergeRows<T>(base: T[], local: T[], remote: T[], id: (row: T) => string,
  merge: (before: T, left: T, right: T) => T) {
  const prior = new Map(base.map(row => [id(row), row]))
  const edits = new Map(local.map(row => [id(row), row]))
  const result: T[] = []
  for (const row of remote) {
    const key = id(row), before = prior.get(key), edit = edits.get(key)
    edits.delete(key)
    if (before && edit) result.push(merge(before, edit, row))
    else if (!before) result.push(row)
  }
  for (const [key, edit] of edits) if (!prior.has(key)) result.push(edit)
  return result
}

function changed<T>(before: T, local: T, remote: T) {
  return JSON.stringify(before) === JSON.stringify(local) ? remote : local
}

function mergeGroup(base: PortableGroup, local: PortableGroup, remote: PortableGroup): PortableGroup {
  const path = (row: {path: string}) => row.path
  const items = mergeRows(base.items, local.items, remote.items, path, changed)
  const paths = new Set(items.map(path))
  const active = changed(base.active, local.active, remote.active)
  const hops = mergeRows(base.hops, local.hops, remote.hops, h => JSON.stringify([h.from, h.to]), changed)
  const reading = mergeRows(base.reading ?? [], local.reading ?? [], remote.reading ?? [], path, changed)
  return {...remote,
    name: changed(base.name, local.name, remote.name), color: changed(base.color, local.color, remote.color),
    archivedAt: changed(base.archivedAt, local.archivedAt, remote.archivedAt),
    tiling: changed(base.tiling, local.tiling, remote.tiling), plan: changed(base.plan, local.plan, remote.plan),
    camera: changed(base.camera, local.camera, remote.camera),
    snapshots: mergeRows(base.snapshots, local.snapshots, remote.snapshots, s => s.name, changed).slice(0, 12),
    items: dissolveSoloTabs(items), hops: hops.filter(h => paths.has(h.from) && paths.has(h.to)),
    reading: reading.filter(r => paths.has(r.path)),
    active: active && paths.has(active) ? active : items.at(-1)?.path,
  }
}

export function mergePortable(baseContent: string, localContent: string, remoteContent: string) {
  const base: Portable = JSON.parse(baseContent), local: Portable = JSON.parse(localContent)
  const remote: Portable = JSON.parse(remoteContent)
  const groups = mergeRows(base.groups, local.groups, remote.groups, g => g.id, mergeGroup)
  const selected = changed(base.selected, local.selected, remote.selected)
  const active = groups.find(g => g.id === selected && !g.archivedAt) ?? groups.find(g => !g.archivedAt)
  if (!active) throw Error(tr('工作区文件格式无效或版本不受支持'))
  return JSON.stringify({...remote, selected: active.id, groups,
    preferences: changed(base.preferences, local.preferences, remote.preferences)}, null, 2) + '\n'
}

export function installPortable(root: string, data: Imported, local: Group[], storage: Storage) {
  const groups = data.groups.map(g => g.group)
  const extra = local.filter(g => !groups.some(next => next.id === g.id))
  const changes = data.groups.map(({group, snapshots}) => {
    const key = snapshotsKey(root, group.id)
    const previous = readSnapshots(root, group.id, storage.getItem(key))
    const next: Snapshot[] = snapshots.map(s => {
      const prior = previous.find(p => p.name === s.name && p.time === s.time)
      return prior ? {...prior, group: {...prior.group, walk: s.group.walk}} : s
    })
    const backups = previous.filter(s => s.backup)
    if (previous.some(p => !p.backup && !next.some(s => s.name === p.name && s.time === p.time))) {
      storage.setItem(key + '.before-pull', encodeSnapshots(previous))
    }
    // 拉取成功后只用同名关系查找要备份的卡片，不转移启动配置和终端身份。
    const existing = local.find(g => g.id === group.id) ?? extra.find(g => g.name === group.name)
    if (existing?.walk.items.length && JSON.stringify(layout(existing.walk)) !== JSON.stringify(layout(group.walk))) {
      const prior = existing.id === group.id ? existing : {...group, walk: existing.walk}
      const backup = {group: prior, name: '', time: Date.now(), backup: true, terminals: [], notesOnly: true}
      return [key, encodeSnapshots([backup, ...next])]
    }
    return [key, encodeSnapshots([...backups, ...next])]
  })
  for (const [key, value] of changes) storage.setItem(key, value)
  return groups
}

import {parseLeaderKey, parseStoredKeybindings, type ShortcutSettings} from './commands.ts'
import {current, readPlan, restoreGroup, restoreGroups, retainGroups, type Group} from './groupState.ts'
import {parsePalette, type Palette, type Theme} from './palettes.ts'
import {sanitizePrefs, type Preferences} from './writingPreferences.ts'
import {encodeSnapshots, readSnapshots, snapshotsKey, type Snapshot} from './workspaceHistory.ts'
import type {WalkState} from './walkState'
import type {Camera} from './graphDrawing'
import {tr} from './i18n.ts'

type Settings = ShortcutSettings & {theme: Theme; palette: Palette; writing: Pick<Preferences, 'font' | 'family' | 'leading' | 'width'>}
type Layout = Pick<WalkState, 'items' | 'hops'>
type Saved = Layout & {name: string; time: number}
type PortableGroup = Layout & Pick<Group, 'id' | 'name' | 'color' | 'plan' | 'archivedAt'> & {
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
  return {writing: {font, family, width, leading}, theme: raw.theme === 'light' || raw.theme === 'dark' ? raw.theme : 'system',
    palette: parsePalette(raw.palette), leaderKey: parseLeaderKey(raw.leaderKey), keybindings: parseStoredKeybindings(JSON.stringify(raw.keybindings))}
}

export function encodePortable(groups: Group[], storage: Storage, prefs?: Settings, selected?: string, views = storage, live?: {id: string; cam: Camera}) {
  const cameras = JSON.parse(views.getItem('wuwei.camera.v1.' + groups[0].walk.root) || '{}')
  const file: Portable = {version: 1, selected, groups: retainGroups(groups).map(({id, name, color, walk, plan, archivedAt}) => {
    const snapshots = readSnapshots(walk.root, id, storage.getItem(snapshotsKey(walk.root, id)))
      .filter(s => !s.backup && s.name.trim()).map(s => ({name: s.name, time: s.time, ...layout(s.group.walk)}))
    const notes = layout(walk)
    const paths = new Set(notes.items.map(c => c.path))
    const positions: [string, number][] = JSON.parse(views.getItem(readingKey(walk.root, id)) || '[]')
    const reading = positions.filter(([path, top]) => paths.has(path) && Number.isFinite(top) && top > 0)
      .map(([path, top]) => ({path, top: Math.round(top)}))
    const active = walk.history[walk.index]
    const position = live?.id === id ? live.cam : cameras[id]?.cam
    return {id, name, color, archivedAt, plan: readPlan(plan), ...notes, snapshots, camera: camera(position), reading, active: paths.has(active) ? active : undefined}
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
      const group = restoreGroup(root, {...base, id, name, color, archivedAt: data === entry ? entry.archivedAt : undefined, walk: {
        root, items, hops, history, index: active >= 0 ? active : items.length - 1, jump: null,
      }})
      if (!group || items.length !== data.items.length || hops.length !== data.hops.length) throw invalid
      return group
    }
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

// 仅比较可同步的结构。当前阅读位置和缩放在两台设备上可以不同。
export function layoutIndex(data: ReturnType<typeof decodePortable>) {
  return data.groups.map(({group, snapshots}) => {
    const {id, name, color, archivedAt, plan, walk} = group
    const cards = layout(walk)
    const saved = snapshots.map(s => ({name: s.name, time: s.time, ...layout(s.group.walk)}))
    return {id, name, paths: cards.items.map(c => c.path), archived: !!archivedAt,
      value: JSON.stringify([name, color, archivedAt, plan, cards, saved])}
  })
}

export type LayoutIndex = ReturnType<typeof layoutIndex>
export function layoutChanges(local: LayoutIndex, remote: LayoutIndex, base?: LayoutIndex) {
  const index = (rows: LayoutIndex) => new Map(rows.map(row => [row.id, row]))
  const a = index(local), b = index(remote), old = index(base || [])
  return [...new Set([...a.keys(), ...b.keys()])].flatMap(id => {
    const left = a.get(id), right = b.get(id), prior = old.get(id)
    if (left?.value === right?.value) return []
    const localOnly = base ? prior?.value === right?.value : !right
    const conflict = !!base && !localOnly && left?.value !== prior?.value
    return [{id, left, right, localOnly, conflict}]
  })
}

export function installPortable(root: string, data: ReturnType<typeof decodePortable>, local: Group[], storage: Storage) {
  const groups = data.groups.map(g => g.group)
  const extra = local.filter(g => !groups.some(next => next.id === g.id))
  if (extra.some(g => groups.some(next => next.name === g.name))) throw Error(tr('存在同名工作组，请先重命名本机工作组'))
  const changes = data.groups.map(({group, snapshots}) => {
    const key = snapshotsKey(root, group.id)
    const previous = readSnapshots(root, group.id, storage.getItem(key))
    const added = snapshots.filter(s => !previous.some(p => p.name === s.name && p.time === s.time))
    const next: Snapshot[] = [...previous, ...added]
    if (next.filter(s => !s.backup).length > 12) throw Error(tr('每组可保留 12 个快照，请先删除旧快照。'))
    const existing = local.find(g => g.id === group.id)
    if (existing?.walk.items.length && JSON.stringify(layout(existing.walk)) !== JSON.stringify(layout(group.walk))) {
      const backup = {group: existing, name: '', time: Date.now(), backup: true, terminals: [], notesOnly: true}
      return [key, encodeSnapshots([backup, ...next.filter(s => !s.backup)])]
    }
    return [key, encodeSnapshots(next)]
  })
  for (const [key, value] of changes) storage.setItem(key, value)
  return groups
}

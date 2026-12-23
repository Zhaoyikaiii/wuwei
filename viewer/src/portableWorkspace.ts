import {parseLeaderKey, parseStoredKeybindings, type ShortcutSettings} from './commands.ts'
import {current, restoreGroup, restoreGroups, type Group} from './groupState.ts'
import {parsePalette, type Palette, type Theme} from './palettes.ts'
import {sanitizePrefs, type Preferences} from './writingPreferences.ts'
import {encodeSnapshots, readSnapshots, snapshotsKey, type Snapshot} from './workspaceHistory.ts'
import type {WalkState} from './walkState'
import {tr} from './i18n.ts'

type Settings = ShortcutSettings & {theme: Theme; palette: Palette; writing: Pick<Preferences, 'font' | 'family' | 'leading' | 'width'>}
type Layout = Pick<WalkState, 'items' | 'hops'>
type Saved = Layout & {name: string; time: number}
type PortableGroup = Layout & Pick<Group, 'id' | 'name' | 'color'> & {snapshots: Saved[]}
type Portable = {version: number; groups: PortableGroup[]; preferences?: Settings}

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

export function encodePortable(groups: Group[], storage: Storage, prefs?: Settings) {
  const file: Portable = {version: 1, groups: groups.map(({id, name, color, walk}) => {
    const snapshots = readSnapshots(walk.root, id, storage.getItem(snapshotsKey(walk.root, id)))
      .filter(s => !s.backup && s.name.trim()).map(s => ({name: s.name, time: s.time, ...layout(s.group.walk)}))
    return {id, name, color, ...layout(walk), snapshots}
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
      const group = restoreGroup(root, {...base, id, name, color, walk: {
        root, items, hops, history: items.map(c => c.path), index: items.length - 1, jump: null,
      }})
      if (!group || items.length !== data.items.length || hops.length !== data.hops.length) throw invalid
      return group
    }
    const snapshots = entry.snapshots.map(s => {
      if (typeof s.name !== 'string' || !s.name.trim() || !Number.isFinite(s.time)) throw invalid
      return {name: s.name, time: s.time, terminals: [], notesOnly: true, group: restore(s)}
    })
    return {group: restore(entry), snapshots}
  })
  return {groups, preferences: file.preferences && settings(file.preferences)}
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

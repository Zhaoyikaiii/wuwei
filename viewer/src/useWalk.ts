import {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {native, syncWorkspaceState, type HerdrMachine, type WorkspaceTerminalSnapshot} from './api.ts'
import {place, placeInView, type Rect} from './boardGeometry.ts'
import {placementViewport} from './boardViewport.ts'
import {readVisits, recordVisits, snapshotsKey, visitChanges, visitsKey} from './workspaceHistory.ts'
import {readingKey} from './portableWorkspace.ts'
import type {Camera, Point} from './graphDrawing'
import * as groups from './groupState.ts'
import type {GroupState, Scope, WorkspaceActionRequest} from './groupState'
import {activate, canvasLayout, change, closeCard, closeUnpinned, detachTab, duplicatePdf, locateCard, mergeIntoTabs, minimize, openCard, resizeFocused, restoreAll, step, switchTab, tileCards, togglePin, toggleSize, toggleSizeLock, toggleTabHost, type Placement, type WalkState} from './walkState.ts'

export type {Card} from './walkState'
export type {Group, Scope} from './groupState'

// Reserve 64px on either side of a 720px reading column when the canvas has room.
function noteSize(plot: Element | null) {
  const width = plot?.clientWidth || window.innerWidth
  const height = plot?.clientHeight || window.innerHeight
  return {w: Math.max(282, Math.min(848, width - 48)), h: Math.max(270, Math.min(960, height - 148))}
}

const store = () => (native ? localStorage : sessionStorage)
const keyOf = (root: string) => 'wuwei.walk.v2.' + root
const newId = () => crypto.randomUUID?.() ?? Date.now().toString(36) + '-' + Math.random().toString(36).slice(2)
const restore = (root: string) => {
  try { if (root) return groups.restoreGroups(root, store().getItem(keyOf(root)), store().getItem('wuwei.walk.v1.' + root), store().getItem(keyOf(root) + '.previous')) } catch {}
  return groups.restoreGroups(root)
}

export function useWalk(root: string) {
  const [state, setState] = useState(() => restore(root))
  if (state.root !== root) setState(restore(root))
  const group = groups.current(state), {history, index} = group.walk
  const cards = useMemo(() => canvasLayout(group.walk), [group.walk])
  const active = cards.visible.length ? history[index] : null
  const importedViews = useMemo(() => new Map<string, Camera>(), [root])
  const previousGroups = useRef(state)
  const fromFile = useRef(false)
  useEffect(() => {
    const before = previousGroups.current
    previousGroups.current = state
    if (fromFile.current) {
      fromFile.current = false
      return
    }
    if (before.root !== root) return
    const change = visitChanges(groups.current(before), group, active)
    const previous = new Map(before.groups.map(g => [g.id, g]))
    for (const next of state.groups) {
      const prev = previous.get(next.id)
      previous.delete(next.id)
      if (next === group || next.archivedAt) continue
      if (prev && prev.walk.items.length > next.walk.items.length) {
        change.closed.push(...visitChanges(prev, next, null).closed)
      }
    }
    // 只清理永久删除和超过归档上限的组，归档本身保留快照与阅读位置。
    for (const id of previous.keys()) {
      localStorage.removeItem(snapshotsKey(root, id))
      store().removeItem(readingKey(root, id))
      importedViews.delete(id)
    }
    if (!root || (!change.opened && !change.closed.length)) return
    const key = visitsKey(root)
    try {
      const history = readVisits(localStorage.getItem(key))
      localStorage.setItem(key, JSON.stringify(recordVisits(history, change, Date.now())))
    } catch { /* 浏览器禁用本地记录时仍可正常浏览。 */ }
  }, [state, root, group, active, importedViews])
  const camera = useRef<{id: string; cam: Camera} | undefined>(undefined)
  const restoreCamera = useRef<{id: string; cam: Camera} | undefined>(undefined)
  const pending = useRef<GroupState | null>(null), syncNow = useRef(false)
  const viewportCenter = useRef({x: 0, y: 0, width: window.innerWidth, height: window.innerHeight})
  const plot = useRef<HTMLDivElement>(null)
  const runtimeMeta = useRef<{machines?: HerdrMachine[]; terminals?: WorkspaceTerminalSnapshot[]}>({})

  const flush = useCallback(() => {
    const v = pending.current
    if (!v) return
    pending.current = null
    const key = keyOf(v.root)
    try {
      const prev = store().getItem(key), next = groups.saveGroups(v)
      if (prev === next) return
      store().setItem(key, next)
      if (prev && JSON.parse(prev)?.groups?.length) store().setItem(key + '.previous', prev)
    } catch { /* 保留最后一次成功保存的布局。 */ }
  }, [])
  const syncRuntimeMeta = useCallback((machines?: HerdrMachine[], terminals?: WorkspaceTerminalSnapshot[]) => {
    runtimeMeta.current = {machines, terminals}
    if (!state.root) return
    void syncWorkspaceState({...groups.snapshotGroups(state), machines, terminals}).catch(() => {})
  }, [state])
  useEffect(() => {
    if (!state.root) return
    const publish = () => void syncWorkspaceState({...groups.snapshotGroups(state), ...runtimeMeta.current}).catch(() => {})
    const heartbeat = window.setInterval(publish, 30000)
    window.addEventListener('pageshow', publish)
    return () => { window.clearInterval(heartbeat); window.removeEventListener('pageshow', publish) }
  }, [state])
  useEffect(() => {
    if (!state.root) return
    window.addEventListener('pagehide', flush)
    return () => { window.removeEventListener('pagehide', flush); flush() }
  }, [state.root, flush])
  useEffect(() => {
    if (!state.root) return
    pending.current = state
    if (syncNow.current) { syncNow.current = false; flush(); return }
    const t = setTimeout(flush, 120)
    return () => clearTimeout(t)
  }, [state, flush])

  const {selected} = state
  const commands = useMemo(() => {
    const update = (apply: (s: GroupState) => GroupState) => setState(groups.groupUpdate(root, selected, apply))
    const walk = (apply: (s: WalkState) => WalkState) => update((p) => groups.updateWalk(p, apply))
    const reveal = (path: string, {from, point, reverse}: Placement, anchor?: Point) => {
      const {w, h} = noteSize(plot.current)
      const view = placementViewport(plot.current, viewportCenter.current)
      walk((prev) => openCard(prev, path, from, (list, src) => {
        if (point) return {x: point.x - w / 2, y: point.y - h / 2, w, h}
        if (src) return place(list, src, w, h)
        return placeInView(list.filter(c => !c.minimized), w, h, view, anchor)
      }, reverse, !!point))
    }
    return {
      plot, viewportCenter, camera, restoreCamera, importedViews, flush,
      importGroups: (incoming: groups.Group[], active: string) => {
        // 从库中恢复时，未列出的本机组不参与下一次写回。保留本机记录和快照。
        const before = previousGroups.current
        const ids = new Set(incoming.map(g => g.id))
        if (before.groups.some(g => !ids.has(g.id) && (g.walk.items.length || g.launch || g.plan))) {
          store().setItem(keyOf(root) + '.before-pull', groups.saveGroups(before))
        }
        fromFile.current = true
        syncNow.current = true
        update(prev => {
          const merged = incoming.map(next => {
            const local = prev.groups.find(g => g.id === next.id)
            return local ? {...next, scope: local.scope, dockCollapsed: local.dockCollapsed, launch: local.launch} : next
          })
          return {...prev, selected: active, groups: merged}
        })
      },
      restoreSnapshot: (snapshot: groups.Group, cam?: Camera) => {
        if (snapshot.id !== selected || snapshot.walk.root !== root) return
        restoreCamera.current = cam && {id: selected, cam}
        syncNow.current = true
        update(state => groups.replace(state, {...snapshot, plan: groups.current(state).plan}))
      },
      open: (path: string, from?: string, anchor?: Point) => reveal(path, {from}, anchor),
      openAt: (path: string, rect: Rect) => walk(prev => openCard(prev, path, undefined, () => rect, false, true)),
      duplicatePdf: (key:string, page:number) => walk(p => duplicatePdf(p, key, page,
        (items, source) => place(items, source, source.w, source.h))),
      setPdfPage: (path: string, pdfPage: number) => walk(p => ({
        ...p, items: p.items.map(c => c.path === path ? {...c, pdfPage} : c),
      })),
      created: (path: string, placement: Placement) => reveal(path, placement),
      locate: (path: string) => walk((p) => locateCard(p, path)),
      locateInGroup: (id: string, path: string) => update(s => groups.locateInGroup(s, id, path)),
      relocate: (from: string, to: string) => update((p) => groups.relocate(p, from, to)),
      close: (path: string) => walk((p) => closeCard(p, path)),
      closeUnpinned: (id = selected) => update(p => {
        const target = p.groups.find(g => g.id === id && !g.archivedAt)
        return target ? groups.replace(p, {...target, walk: closeUnpinned(target.walk)}) : p
      }),
      toggleTabHost: (path: string) => walk(p => toggleTabHost(p, path)),
      switchTab: (path: string) => walk(p => switchTab(p, path)),
      detachTab: (path: string, point?: Point) => walk(p => detachTab(p, path, (items, source) => (
        point ? {x: Math.round(point.x - source.w / 2), y: Math.round(point.y - 22), w: source.w, h: source.h} : place(items, source, source.w, source.h)
      ))),
      mergeNoteIntoTabs: (targetPath: string, sourcePaths: string[]) => walk(p => mergeIntoTabs(p, targetPath, sourcePaths)),
      mergeUnpinnedIntoTabs: (path: string) => walk(p => mergeIntoTabs(p, path)),
      togglePin: (path: string) => walk((p) => togglePin(p, path)),
      toggleSizeLock: (path: string) => walk((p) => toggleSizeLock(p, path)),
      change: (path: string, rect: Rect) => walk((p) => change(p, path, rect)),
      tile: (width: number, height: number, plan?: Parameters<typeof tileCards>[3]) => walk((p) => tileCards(p, width, height, plan)),
      setTiling: (tiling: groups.Group['tiling']) => update(p => groups.replace(p, {...groups.current(p), tiling})),
      resizeFocused: (path: string, width: number, height: number, delta: 1 | -1) => walk((p) => resizeFocused(p, path, width, height, delta)),
      toggleSize: (path: string, width: number, height: number) => walk((p) => toggleSize(p, path, width, height)),
      step: (delta: number) => walk((p) => step(p, delta)),
      activate: (path: string) => walk((p) => activate(p, path)),
      minimize: (path: string) => walk((p) => minimize(p, path)),
      minimizeAll: () => walk((p) => minimize(p)),
      restoreAll: () => walk(restoreAll),
      setScope: (patch: Partial<Scope>) => update((p) => groups.setScope(p, patch)),
      setPlan: (plan: groups.GroupPlan) => update(p => groups.replace(p, {...groups.current(p), plan})),
      setLaunch: (launch: NonNullable<groups.Group['launch']>) => update((p) => groups.setLaunch(p, launch)),
      setDockCollapsed: (collapsed: boolean) => update((p) => groups.setDockCollapsed(p, collapsed)),
      selectGroup: (id: string) => update((p) => groups.selectGroup(p, id)),
      archiveGroup: (id: string) => {
        const time = Date.now(), replacement = newId()
        update(p => groups.archiveGroup(p, id, time, replacement))
      },
      restoreArchivedGroup: (id: string) => update(p => groups.restoreArchivedGroup(p, id)),
      createGroup: (name: string, color: number, paths: string[], copy: boolean, sourceId: string) =>
        update((p) => groups.createGroup(p, newId(), name, color, paths, copy, sourceId)),
      applyWorkspaceAction: (req: WorkspaceActionRequest) => {
        const {w, h} = noteSize(plot.current)
        const id = newId()
        syncNow.current = true
        setState((prev) => (prev.root === root ? groups.applyWorkspaceAction(prev, id, req, {w, h}) : prev))
      },
      editGroup: (id: string, name: string, color: number) => update((p) => groups.editGroup(p, id, name, color)),
      fromTemplate: (id: string) => {
        const next = newId()
        update(p => groups.fromTemplate(p, id, next))
      },
      removeGroup: (item: groups.Group) => {
        const {id} = item
        const data = {item, snapshots: localStorage.getItem(snapshotsKey(root, id)), reading: store().getItem(readingKey(root, id))}
        store().setItem(keyOf(root) + '.deleted', JSON.stringify(data))
        update(p => groups.removeGroup(p, id))
      },
      lastDeleted: () => {
        try {
          const data = JSON.parse(store().getItem(keyOf(root) + '.deleted') || 'null')
          return data ? groups.restoreGroup(root, data.item) : null
        } catch { return null }
      },
      undoDeletion: (item: groups.Group) => {
        const key = keyOf(root) + '.deleted'
        const data = JSON.parse(store().getItem(key) || 'null')
        if (!data || data.item.id !== item.id) return
        if (data.snapshots) localStorage.setItem(snapshotsKey(root, item.id), data.snapshots)
        if (data.reading) store().setItem(readingKey(root, item.id), data.reading)
        syncNow.current = true
        update(p => p.groups.some(g => g.id === item.id || g.name === item.name) ? p :
          {...p, groups: [...p.groups, {...item, archivedAt: undefined}], selected: item.id})
        store().removeItem(key)
      },
      transfer: (paths: string[], targetId: string, copy: boolean, sourceId: string) => update((p) => groups.transfer(p, paths, targetId, copy, sourceId)),
    }
  }, [root, selected, importedViews, flush])

  return useMemo(() => ({...group.walk, ...cards, active, group, groups: state.groups.filter(g => !g.archivedAt),
    allGroups: state.groups, syncRuntimeMeta, commands, ...commands}), [group, state.groups, cards, active, syncRuntimeMeta, commands])
}
export type Walk = ReturnType<typeof useWalk>

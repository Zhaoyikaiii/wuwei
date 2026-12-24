import {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {agentApi, errorText, native, type HerdrInfo, type HerdrTerminal} from './api'
import {terminalLayout, type StoredTerminal} from './workspaceHistory'
import {resumeAgent, resumeArgs} from './workspaceTerminal'
import {place, type Rect} from './boardGeometry'
import type {Point} from './graphDrawing'

export interface CanvasTerminalCard {
  id: string
  terminal: string
  machine: string
  title: string
  program: string
  cwd: string
  x: number
  y: number
  w: number
  h: number
  tabGroup?: string
  originalRect?: Rect
  minimized?: boolean
  sessionId?: string
  generation?: number
  status: 'connecting' | 'ready' | 'disconnected' | 'error'
  retries?: number
  retryAt?: number
  error?: string
}

export interface CanvasTerminalsController {
  items: CanvasTerminalCard[]
  groups: Record<string, CanvasTerminalCard[]>
  currentGroupId: string
  visible: CanvasTerminalCard[]
  docked: CanvasTerminalCard[]
  activeId: string | null
  reconnect: (card: CanvasTerminalCard, mode?: 'new' | 'resume') => void
  restoreLayout: (saved: StoredTerminal[], active?: string) => void
  place: (term: HerdrTerminal, point?: Point, tabGroup?: string) => Promise<string | null>
  attachToTabGroup: (idOrAddress: string, tabGroup: string) => void
  rebindTabGroup: (fromGroup: string, toGroup: string) => void
  detachFromTabGroup: (id: string, point?: Point) => void
  move: (id: string, rect: Rect) => void
  activate: (id: string) => void
  deactivate: () => void
  toggleFullscreen: (id: string, area: {width: number; height: number}, center?: Point) => void
  minimize: (id: string) => void
  restore: (id: string) => void
  minimizeAll: () => void
  restoreAll: () => void
  remove: (id: string) => void
  removeByAddress: (address: string, sourceGroup?: string) => void
  transferToGroup: (address: string, targetGroupId: string, sourceGroupId?: string) => boolean
  hasTerminal: (address: string) => boolean
  isMinimized: (address: string) => boolean
  hideByAddress: (address: string) => void
}

const uid = () => `cterm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
const storage = () => (native ? localStorage : sessionStorage)
const groupKey = (groupId: string) => groupId || 'default'
const storageKey = (root: string, groupId: string) => `wuwei.canvas-terms.v2.${root}.${groupKey(groupId)}`

function loadStored(root: string, groupId: string): CanvasTerminalCard[] {
  if (!root) return []
  try {
    const raw = storage().getItem(storageKey(root, groupId))
    if (!raw) return []
    const parsed = JSON.parse(raw) as StoredTerminal[]
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item) => item && typeof item.terminal === 'string' && item.terminal.trim() !== '')
      .map((item) => ({
        id: uid(),
        terminal: item.terminal,
        machine: item.machine || '',
        title: item.title || item.terminal,
        program: item.program || '',
        cwd: item.cwd || '',
        x: Number.isFinite(item.x) ? item.x : 80,
        y: Number.isFinite(item.y) ? item.y : 80,
        w: Number.isFinite(item.w) ? Math.max(360, item.w) : 560,
        h: Number.isFinite(item.h) ? Math.max(240, item.h) : 400,
        tabGroup: typeof item.tabGroup === 'string' && item.tabGroup.trim() ? item.tabGroup : undefined,
        minimized: !!item.minimized,
        originalRect: item.originalRect && [item.originalRect.x, item.originalRect.y, item.originalRect.w, item.originalRect.h].every(Number.isFinite)
          ? item.originalRect : undefined,
        status: 'disconnected',
      }))
  } catch {
    return []
  }
}

function saveStored(root: string, groupId: string, items: CanvasTerminalCard[]) {
  if (!root) return
  try {
    storage().setItem(storageKey(root, groupId), JSON.stringify(terminalLayout(items)))
  } catch {}
}

export function useCanvasTerminals(
  root: string,
  groupId: string,
  herdr: HerdrInfo | null,
  herdrScope: string,
  noteRects: () => Rect[],
  viewportCenter: () => Point,
): CanvasTerminalsController {
  const gKey = groupKey(groupId)
  const scopeKey = `${root}\0${groupId}`
  const [byGroup, setByGroup] = useState<Record<string, CanvasTerminalCard[]>>(() => (root ? {[gKey]: loadStored(root, groupId)} : {}))
  const [activeByGroup, setActiveByGroup] = useState<Record<string, string | null>>({})
  // Returning to a vault starts a new lifetime, even when the path matches.
  const vault = useMemo(() => ({root}), [root])
  const currentVault = useRef(vault)
  const switchingVault = currentVault.current !== vault
  const byGroupRef = useRef(byGroup)
  byGroupRef.current = byGroup
  const connecting = useRef(new Set<string>())

  // Keep canvas terminal sessions alive when switching workspace groups inside the same vault;
  // only tear them down when switching to a different vault root.
  useEffect(() => {
    if (currentVault.current === vault) return
    for (const list of Object.values(byGroupRef.current)) {
      for (const c of list) void agentApi.close(c.id).catch(() => {})
    }
    connecting.current.clear()
    currentVault.current = vault
    setByGroup(root ? {[gKey]: loadStored(root, groupId)} : {})
    setActiveByGroup({})
  }, [root, groupId, gKey, vault])

  // Lazily load a workspace group's stored terminal cards the first time it is visited.
  useEffect(() => {
    if (!root || switchingVault) return
    setByGroup((prev) => (gKey in prev ? prev : {...prev, [gKey]: loadStored(root, groupId)}))
  }, [root, groupId, gKey, switchingVault])

  // Close all canvas terminal sessions on unmount.
  useEffect(() => () => {
    for (const list of Object.values(byGroupRef.current)) {
      for (const c of list) void agentApi.close(c.id).catch(() => {})
    }
  }, [])

  const items = switchingVault ? [] : byGroup[gKey] || []
  // 卡片 ID 每次启动都会改变，只保存当前库和组内可见终端的地址。
  const activeId = switchingVault ? null : activeByGroup[gKey] ?? null
  const loaded = !switchingVault && !!byGroup[gKey]
  const activeAddress = items.find(c => c.id === activeId && !c.minimized)?.terminal
  useEffect(() => {
    if (!root || !loaded) return
    const key = storageKey(root, groupId) + '.active'
    try {
      if (activeByGroup[gKey] === undefined) {
        const address = storage().getItem(key)
        const saved = byGroupRef.current[gKey]?.find(c => !c.minimized && c.terminal === address)
        setActiveByGroup(prev => prev[gKey] === undefined ? {...prev, [gKey]: saved?.id || null} : prev)
      } else if (activeAddress) storage().setItem(key, activeAddress)
      else storage().removeItem(key)
    } catch {}
  }, [root, groupId, loaded, activeByGroup, gKey, activeAddress])

  const updateGroup = useCallback((targetGroup: string, updater: (prev: CanvasTerminalCard[]) => CanvasTerminalCard[]) => {
    setByGroup((prev) => {
      if (currentVault.current !== vault) return prev
      const cur = prev[targetGroup] || []
      const next = updater(cur)
      if (next === cur) return prev
      if (vault.root) saveStored(vault.root, targetGroup, next)
      return {...prev, [targetGroup]: next}
    })
  }, [vault])

  const connectCard = useCallback(async (targetGroup: string, cardId: string, address: string, rebuild?: CanvasTerminalCard, resume = false) => {
    if (!root || currentVault.current !== vault || connecting.current.has(cardId)) return
    connecting.current.add(cardId)
    updateGroup(targetGroup, (prev) => prev.map((c) => (c.id === cardId ? {...c, status: 'connecting', error: ''} : c)))
    try {
      const present = () => currentVault.current === vault && byGroupRef.current[targetGroup]?.some(card => card.id === cardId)
      if (rebuild) {
        // 只重建已识别的启动程序，保留原机器和目录，不重放输入、命令行参数或审批策略。
        const command = resumeAgent(rebuild.program)
        const args = resume && command ? resumeArgs(command) : undefined
        const fresh = await agentApi.spawnHerdr({vault_root: root, group_id: targetGroup, card_id: cardId,
          machine: rebuild.machine || undefined, cwd: rebuild.cwd || undefined, command, args})
        if (!present()) return
        address = fresh.address
        updateGroup(targetGroup, prev => prev.map(c => c.id !== cardId ? c : {...c, terminal: address,
          title: fresh.title || fresh.name || address, program: fresh.program || command || 'shell',
          cwd: fresh.cwd || c.cwd, machine: fresh.machine || c.machine, retries: 0, sessionId: undefined, generation: undefined}))
      }
      const info = await agentApi.start({vault_root: root, group_id: targetGroup, card_id: cardId, provider: 'herdr:terminal', terminal: address})
      if (!present()) { await agentApi.close(cardId); return }
      updateGroup(targetGroup, (prev) =>
        prev.map((c) =>
          c.id === cardId
            ? {
                ...c,
                sessionId: info.session_id,
                generation: info.generation,
                title: info.agent_name || c.title,
                status: 'ready', retries: 0, retryAt: undefined,
                error: '',
              }
            : c,
        ),
      )
    } catch (e) {
      updateGroup(targetGroup, (prev) =>
        prev.map(c => {
          if (c.id !== cardId) return c
          const retries = (c.retries || 0) + 1
          return {...c, status: 'error', sessionId: undefined, generation: undefined, error: errorText(e), retries, retryAt: Date.now() + 2000 * 2 ** Math.min(5, retries)}
        }),
      )
    } finally {
      connecting.current.delete(cardId)
    }
  }, [root, vault, updateGroup])

  const restoreLayout = useCallback((saved: StoredTerminal[], active?: string) => {
    const previous = byGroupRef.current[gKey] || []
    const restored = saved.map((layout): CanvasTerminalCard => {
      const live = previous.find(c => c.terminal === layout.terminal && c.machine === layout.machine)
      return live
        ? {...live, x: layout.x, y: layout.y, w: layout.w, h: layout.h, minimized: layout.minimized,
          tabGroup: layout.tabGroup, originalRect: layout.originalRect}
        : {...layout, id: uid(), status: 'disconnected'}
    })
    updateGroup(gKey, () => restored)
    const focused = restored.find(c => c.terminal === active && !c.minimized)
    setActiveByGroup(prev => ({...prev, [gKey]: focused?.id || null}))
    // 仅解除旧画布卡片的观察，不终止 Herdr 进程。新卡片沿用相同机器、工作组和地址的重连检查。
    for (const c of previous) {
      if (!restored.some(next => next.id === c.id)) void agentApi.close(c.id).catch(() => {})
    }
  }, [gKey, updateGroup])

  const reconnect = useCallback((card: CanvasTerminalCard, mode?: 'new' | 'resume') => {
    if (!byGroupRef.current[gKey]?.some(c => c.id === card.id && c.terminal === card.terminal)) return
    void connectCard(gKey, card.id, card.terminal, mode ? card : undefined, mode === 'resume')
  }, [connectCard, gKey])

  const addresses = items.map(c => c.id).join(',')
  // Auto-connect restored canvas terminals when matching scope Herdr info reports them live, and refresh metadata.
  useEffect(() => {
    if (!root || switchingVault || !herdr?.terminals || herdrScope !== scopeKey) return
    const liveMap = new Map(herdr.terminals.filter(t => t.state !== 'finished' && (!t.group_id || t.group_id === gKey))
      .map(t => [t.address, t]))
    const currentCards = byGroupRef.current[gKey] || []
    if (!currentCards.length) return

    const toConnect: CanvasTerminalCard[] = []
    for (const card of currentCards) {
      const live = liveMap.get(card.terminal)
      const retry = card.status === 'error' && !!card.retryAt && card.retryAt <= Date.now() && (card.retries || 0) < 4
      if (live && (live.machine || '') === card.machine && (retry || card.status === 'disconnected') && !card.sessionId && !connecting.current.has(card.id)) {
        toConnect.push(card)
      }
    }

    updateGroup(gKey, (prev) => {
      let changed = false
      const next = prev.map((card) => {
        const live = liveMap.get(card.terminal)
        if (!live || (live.machine || '') !== card.machine) return card
        const nextTitle = live.title || live.name || live.program || card.title
        const nextProg = live.program || live.agent || card.program
        const nextCwd = live.cwd || card.cwd
        const nextMachine = live.machine || card.machine
        if (nextTitle !== card.title || nextProg !== card.program || nextCwd !== card.cwd || nextMachine !== card.machine) {
          changed = true
          return {...card, title: nextTitle, program: nextProg, cwd: nextCwd, machine: nextMachine}
        }
        return card
      })
      return changed ? next : prev
    })

    for (const card of toConnect) {
      void connectCard(gKey, card.id, card.terminal)
    }
  }, [herdr, herdrScope, scopeKey, switchingVault, root, gKey, addresses, updateGroup, connectCard])

  const placeCard = useCallback(async (term: HerdrTerminal, point?: Point, tabGroup?: string): Promise<string | null> => {
    if (!root || currentVault.current !== vault || (term.group_id && term.group_id !== gKey)) return null
    const currentCards = byGroupRef.current[gKey] || []
    const existing = currentCards.find((c) => c.terminal === term.address)
    if (existing) {
      const needsTabUpdate = tabGroup !== undefined && existing.tabGroup !== tabGroup
      const needsReposition = !!point && (
        existing.minimized ||
        Math.abs((existing.x + existing.w / 2) - point.x) > 360 ||
        Math.abs((existing.y + existing.h / 2) - point.y) > 260
      )
      if (existing.minimized || needsReposition || needsTabUpdate) {
        updateGroup(gKey, (prev) => prev.map((c) => (
          c.id === existing.id
            ? {
                ...c,
                minimized: false,
                ...(tabGroup !== undefined ? {tabGroup: tabGroup || undefined} : {}),
                ...(needsReposition && point ? {x: Math.round(point.x - c.w / 2), y: Math.round(point.y - c.h / 2)} : {}),
              }
            : c
        )))
      }
      setActiveByGroup((prev) => ({...prev, [gKey]: existing.id}))
      if (!existing.sessionId || existing.status !== 'ready') {
        await connectCard(gKey, existing.id, existing.terminal)
      }
      return existing.id
    }
    const w = 580, h = 420
    const occupied: Rect[] = [...noteRects(), ...currentCards.filter((c) => !c.minimized && !c.tabGroup).map((c) => ({x: c.x, y: c.y, w: c.w, h: c.h}))]
    const rect = point
      ? {x: Math.round(point.x - w / 2), y: Math.round(point.y - h / 2), w, h}
      : occupied.length
        ? place(occupied, undefined, w, h)
        : (() => { const pt = viewportCenter(); return {x: Math.round(pt.x - w / 2), y: Math.round(pt.y - h / 2), w, h} })()
    const id = uid()
    const card: CanvasTerminalCard = {
      id,
      terminal: term.address,
      machine: term.machine || '',
      title: term.title || term.name || term.program || term.address,
      program: term.program || term.agent || '',
      cwd: term.cwd || '',
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      w: Math.round(rect.w),
      h: Math.round(rect.h),
      ...(tabGroup ? {tabGroup} : {}),
      status: 'connecting',
    }
    updateGroup(gKey, (prev) => [...prev, card])
    setActiveByGroup((prev) => ({...prev, [gKey]: id}))
    await connectCard(gKey, id, term.address)
    return id
  }, [root, vault, gKey, noteRects, viewportCenter, updateGroup, connectCard])

  const attachToTabGroup = useCallback((idOrAddress: string, tabGroup: string) => {
    if (!tabGroup) return
    const targetId = byGroupRef.current[gKey]?.find(c => c.id === idOrAddress || c.terminal === idOrAddress)?.id
    if (!targetId) return
    updateGroup(gKey, (prev) => prev.map((c) => {
      if (c.id !== targetId) return c
      const {originalRect, ...rest} = c
      void originalRect
      return {...rest, minimized: false, tabGroup}
    }))
    setActiveByGroup((prev) => ({...prev, [gKey]: targetId}))
  }, [gKey, updateGroup])

  const rebindTabGroup = useCallback((fromGroup: string, toGroup: string) => {
    if (!fromGroup || !toGroup || fromGroup === toGroup) return
    updateGroup(gKey, (prev) => {
      if (!prev.some((c) => c.tabGroup === fromGroup)) return prev
      return prev.map((c) => (c.tabGroup === fromGroup ? {...c, tabGroup: toGroup} : c))
    })
  }, [gKey, updateGroup])

  const detachFromTabGroup = useCallback((id: string, point?: Point) => {
    updateGroup(gKey, (prev) => {
      const card = prev.find((c) => c.id === id)
      if (!card) return prev
      const occupied: Rect[] = [...noteRects(), ...prev.filter((c) => c.id !== id && !c.minimized && !c.tabGroup).map((c) => ({x: c.x, y: c.y, w: c.w, h: c.h}))]
      const rect = point
        ? {x: Math.round(point.x - card.w / 2), y: Math.round(point.y - 22), w: card.w, h: card.h}
        : place(occupied, undefined, card.w, card.h)
      return prev.map((c) => {
        if (c.id !== id) return c
        const {tabGroup, ...rest} = c
        void tabGroup
        return {...rest, minimized: false, x: Math.round(rect.x), y: Math.round(rect.y)}
      })
    })
    setActiveByGroup((prev) => ({...prev, [gKey]: id}))
  }, [gKey, noteRects, updateGroup])

  const move = useCallback((id: string, rect: Rect) => {
    updateGroup(gKey, (prev) => prev.map((c) => {
      if (c.id !== id) return c
      const next: CanvasTerminalCard = {...c, x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.w), h: Math.round(rect.h)}
      if (next.w !== c.w || next.h !== c.h) delete next.originalRect
      return next
    }))
  }, [gKey, updateGroup])

  const toggleFullscreen = useCallback((id: string, area: {width: number; height: number}, center?: Point) => {
    updateGroup(gKey, (prev) => prev.map((c) => {
      if (c.id !== id) return c
      if (c.originalRect) {
        const {originalRect, ...rest} = c
        return {...rest, minimized: false, x: Math.round(originalRect.x), y: Math.round(originalRect.y), w: Math.round(originalRect.w), h: Math.round(originalRect.h)}
      }
      const w = Math.max(360, Math.round(area.width))
      const h = Math.max(240, Math.round(area.height))
      const pt = center ?? viewportCenter()
      return {
        ...c,
        minimized: false,
        originalRect: {x: c.x, y: c.y, w: c.w, h: c.h},
        x: Math.round(pt.x - w / 2),
        y: Math.round(pt.y - h / 2),
        w,
        h,
      }
    }))
    setActiveByGroup((prev) => ({...prev, [gKey]: id}))
  }, [gKey, updateGroup, viewportCenter])

  const activate = useCallback((id: string) => {
    setActiveByGroup((prev) => ({...prev, [gKey]: id}))
  }, [gKey])

  const deactivate = useCallback(() => {
    setActiveByGroup((prev) => (prev[gKey] ? {...prev, [gKey]: null} : prev))
  }, [gKey])

  const minimize = useCallback((id: string) => {
    updateGroup(gKey, (prev) => prev.map((c) => (c.id === id ? {...c, minimized: true} : c)))
    setActiveByGroup((prev) => (prev[gKey] === id ? {...prev, [gKey]: null} : prev))
  }, [gKey, updateGroup])

  const restore = useCallback((id: string) => {
    updateGroup(gKey, (prev) => prev.map((c) => (c.id === id ? {...c, minimized: false} : c)))
    setActiveByGroup((prev) => ({...prev, [gKey]: id}))
  }, [gKey, updateGroup])

  const minimizeAll = useCallback(() => {
    updateGroup(gKey, (prev) => (prev.some((c) => !c.minimized) ? prev.map((c) => ({...c, minimized: true})) : prev))
    setActiveByGroup((prev) => ({...prev, [gKey]: null}))
  }, [gKey, updateGroup])

  const restoreAll = useCallback(() => {
    updateGroup(gKey, (prev) => (prev.some((c) => c.minimized) ? prev.map((c) => ({...c, minimized: false})) : prev))
  }, [gKey, updateGroup])

  const remove = useCallback((id: string) => {
    updateGroup(gKey, (prev) => prev.filter((c) => c.id !== id))
    setActiveByGroup((prev) => (prev[gKey] === id ? {...prev, [gKey]: null} : prev))
    void agentApi.close(id).catch(() => {})
  }, [gKey, updateGroup])

  const removeByAddress = useCallback((address: string, sourceGroup = gKey) => {
    if (currentVault.current !== vault) return
    const stored = byGroupRef.current[sourceGroup] ?? loadStored(root, sourceGroup)
    const victims = stored.filter((c) => c.terminal === address)
    if (!victims.length) return
    setByGroup(prev => {
      const next = (prev[sourceGroup] ?? stored).filter(c => c.terminal !== address)
      saveStored(root, sourceGroup, next)
      return {...prev, [sourceGroup]: next}
    })
    setActiveByGroup((prev) => (victims.some((v) => v.id === prev[sourceGroup]) ? {...prev, [sourceGroup]: null} : prev))
    for (const v of victims) void agentApi.close(v.id).catch(() => {})
  }, [gKey, root, vault])

  const transferToGroup = useCallback((address: string, targetGroupId: string, sourceGroupId?: string) => {
    const src = groupKey(sourceGroupId ?? gKey)
    const dst = groupKey(targetGroupId)
    if (!root || dst === src) return false
    const srcCards = src in byGroupRef.current ? byGroupRef.current[src] || [] : loadStored(root, src)
    const moving = srcCards.filter((c) => c.terminal === address)
    if (!moving.length) return false
    setByGroup((prev) => {
      const baseFrom = src in prev ? prev[src] || [] : loadStored(root, src)
      const from = baseFrom.filter((c) => c.terminal !== address)
      const baseTo = dst in prev ? prev[dst] : loadStored(root, dst)
      const existing = new Set(baseTo.map((c) => c.terminal))
      const added = moving.filter((c) => !existing.has(c.terminal)).map((c) => {
        const {tabGroup, ...rest} = c
        void tabGroup
        return {...rest, minimized: false}
      })
      const to = [...baseTo, ...added]
      saveStored(root, src, from)
      saveStored(root, dst, to)
      return {...prev, [src]: from, [dst]: to}
    })
    setActiveByGroup((prev) => ({
      ...prev,
      [src]: moving.some((m) => m.id === prev[src]) ? null : prev[src] ?? null,
      [dst]: moving[0].id,
    }))
    return true
  }, [root, gKey])

  const hideByAddress = useCallback((address: string) => {
    const targets = (byGroupRef.current[gKey] || []).filter((c) => c.terminal === address && !c.minimized)
    if (!targets.length) return
    updateGroup(gKey, (prev) => prev.map((c) => (c.terminal === address ? {...c, minimized: true} : c)))
    setActiveByGroup((prev) => (targets.some((v) => v.id === prev[gKey]) ? {...prev, [gKey]: null} : prev))
  }, [gKey, updateGroup])

  const hasTerminal = useCallback((address: string) => (byGroupRef.current[gKey] || []).some((c) => c.terminal === address), [gKey])
  const isMinimized = useCallback((address: string) => {
    const card = (byGroupRef.current[gKey] || []).find((c) => c.terminal === address)
    return !!card?.minimized
  }, [gKey])
  const visible = items.filter((c) => !c.minimized)
  const docked = items.filter((c) => c.minimized)

  return {items, groups: switchingVault ? {} : byGroup, currentGroupId: gKey, visible, docked, activeId, reconnect, restoreLayout, place: placeCard, attachToTabGroup, rebindTabGroup, detachFromTabGroup, move, activate, deactivate, toggleFullscreen, minimize, restore, minimizeAll, restoreAll, remove, removeByAddress, transferToGroup, hasTerminal, isMinimized, hideByAddress}
}

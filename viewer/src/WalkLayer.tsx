import {tr} from './i18n.ts'
import {useLanguage} from './Language'
import {useNearCanvas} from './useNearCanvas'
import {memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type RefObject} from 'react'
import {CardContent, type Connections} from './CardContent'
import {Icon} from './Icon'
import {nodeColor, nodeTypeLabel, type GlobalNode} from './globalTypes'
import {bounds, connector, noteLimits, type Rect} from './boardGeometry'
import {beginCardDrag, resizeCorners, type CardLimits, type ResizeCorner} from './cardDrag.ts'
import {tilingArea} from './boardViewport'
import {formatCombo, resolveShortcut, toAriaKeyShortcuts, withShortcutHint} from './commands'
import {useView} from './store'
import type {Card, Group, Walk} from './useWalk'
import {canvasLayout, newTabGroup, tileCards} from './walkState'
import type {AgentController} from './useAgentCards'
import type {CanvasTerminalCard, CanvasTerminalsController} from './useCanvasTerminals'
import {agentApi, type HerdrTerminal} from './api'
import {useDesk} from './desk'
import {machineAccent} from './HerdrHub'
import {HerdrScreen} from './HerdrScreen'
import {TerminalCanvasCard, RebuildTerminal} from './TerminalCanvasCard'

export interface Board {
  kanban?: ReturnType<typeof import('./KanbanCard').useKanban>['panel']
  walk: Walk; cards: Map<string, GlobalNode>; links: Connections; revision: number
  search: () => void; local: (path: string) => void; create: (point?: {x: number; y: number}) => void
  organize: (path: string) => void; agents?: AgentController; terminals?: CanvasTerminalsController
  moveTerminalToGroup?: (address: string, targetGroupId: string, sourceGroupId?: string) => void
}

export interface CardDropTarget {
  el: HTMLElement
  attr: string
}

export interface CardDropSpec {
  find: (clientX: number, clientY: number) => CardDropTarget | null
  commit: (el: HTMLElement) => void
}

export function findGroupTabAt(clientX: number, clientY: number): HTMLElement | null {
  for (const el of document.elementsFromPoint(clientX, clientY)) {
    const tab = (el as HTMLElement).closest?.<HTMLElement>('.group-tab[data-group-id]')
    if (tab && tab.dataset.current !== 'true') return tab
  }
  return null
}

export function sheetTabGroupId(items: Card[], card: Card): string {
  return card.tabGroup || newTabGroup(items, card.path)
}

export function findNoteCardAt(clientX: number, clientY: number, excludeEl?: HTMLElement | null): HTMLElement | null {
  for (const el of document.elementsFromPoint(clientX, clientY)) {
    const card = (el as HTMLElement).closest?.<HTMLElement>('.walk-card[data-note-path]')
    if (card && card !== excludeEl && !card.hidden && !card.closest('[hidden]')) return card
  }
  return null
}

export function findCombinableCardAt(clientX: number, clientY: number, excludeEl?: HTMLElement | null): HTMLElement | null {
  for (const el of document.elementsFromPoint(clientX, clientY)) {
    const card = (el as HTMLElement).closest?.<HTMLElement>('.walk-card[data-note-path],.walk-card.terminal-card[data-terminal-id]')
    if (card && card !== excludeEl && !card.hidden && !card.closest('[hidden]')) return card
  }
  return null
}

function boardPointFromClient(clientX: number, clientY: number): {x: number; y: number} | null {
  const plane = document.querySelector<HTMLElement>('.walk-plane')
  if (!plane) return null
  const rect = plane.getBoundingClientRect()
  const style = getComputedStyle(plane)
  const matrix = new DOMMatrixReadOnly(style.transform === 'none' ? '' : style.transform)
  const scale = matrix.a || 1
  return {
    x: Math.round((clientX - rect.left) / scale),
    y: Math.round((clientY - rect.top) / scale),
  }
}

export function useCardDrag(
  cardRef: RefObject<HTMLElement | null>,
  rect: Rect,
  limits: CardLimits,
  onCommit: (next: Rect) => void,
  onLive?: (next: Rect | null) => void,
  drop?: CardDropSpec,
) {
  const drag = useRef<ReturnType<typeof beginCardDrag> | null>(null)
  const resizing = useRef(false)
  const hovered = useRef<CardDropTarget | null>(null)
  const clearHover = () => {
    if (!hovered.current) return
    hovered.current.el.removeAttribute(hovered.current.attr)
    hovered.current = null
  }
  useLayoutEffect(() => () => { clearHover(); drag.current?.cancel(); drag.current = null }, [])
  function down(e: PointerEvent<HTMLDivElement>, resize: boolean | ResizeCorner = false) {
    if (drag.current || e.button !== 0 || (!resize && (e.target as HTMLElement).closest('button,select,option,input'))) return
    e.preventDefault()
    if (resize) e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    resizing.current = !!resize
    drag.current = beginCardDrag(cardRef.current!, rect, limits, e, resize, onLive)
  }
  function onPointerMove(e: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId !== e.pointerId) return
    drag.current.move(e)
    if (!resizing.current && drop) {
      const next = drop.find(e.clientX, e.clientY)
      if (hovered.current?.el !== next?.el || hovered.current?.attr !== next?.attr) {
        clearHover()
        if (next) {
          next.el.setAttribute(next.attr, 'true')
          hovered.current = next
        }
      }
    }
  }
  function finish(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current
    if (d?.pointerId !== e.pointerId) return
    drag.current = null
    const target = !resizing.current && drop ? (drop.find(e.clientX, e.clientY) ?? hovered.current) : null
    clearHover()
    if (e.type !== 'pointerup') return d.cancel()
    if (target && drop) {
      d.cancel()
      drop.commit(target.el)
      return
    }
    d.move(e)
    const next = d.finish()
    if (next) onCommit(next)
  }
  const {x, y, w, h} = rect
  // 展开时与 planeTransform 反向取整，避免奇数宽高下两个半像素叠成 1px 偏移。
  const dpr = 'originalSize' in rect && rect.originalSize ? window.devicePixelRatio : 0
  const snap = (v: number) => dpr ? -Math.round(-v * dpr) / dpr : Math.round(v)
  return {down, bind: {onPointerMove, onPointerUp: finish, onPointerCancel: finish, onLostPointerCapture: finish}, style: {width: Math.round(w), height: Math.round(h), transform: `translate(${snap(x)}px,${snap(y)}px)`}}
}

export function CardResizeHandles({frame}: {frame: Pick<ReturnType<typeof useCardDrag>, 'down' | 'bind'>}) {
  return (
    <>
      {resizeCorners.map((corner) => (
        <div key={corner} className={`card-resize card-resize-${corner}`} data-resize-corner={corner} aria-hidden="true"
          title={tr('拖动调整大小')} onPointerDown={(e) => frame.down(e, corner)} {...frame.bind}>
          {corner === 'se' && <Icon name="resize" />}
        </div>
      ))}
    </>
  )
}

export function CardPin({walk, card, title}: {walk: Pick<Walk, 'togglePin'>; card: Card; title: string}) {
  const label = card.pinned ? tr('取消固定') : tr('固定')
  return <button className="icon-button card-pin" aria-label={label + ' ' + title} aria-pressed={!!card.pinned} title={card.pinned ? label : tr('固定笔记，批量关闭时保留')} onClick={() => walk.togglePin(card.path)}><Icon name="pin" /></button>
}

type SheetProps = Pick<Board, 'links' | 'revision' | 'cards' | 'organize' | 'local' | 'search' | 'moveTerminalToGroup'> & {
  jump: Walk['jump']
  walk: Walk['commands']; groupId: string; groupItems: Card[]; sheetTabGroup: string; card: Card; tabs: Card[]; canMerge: boolean; active: boolean; onLive: (path: string, rect: Rect | null) => void; onFocusNote?: () => void
  attachedTerminals: CanvasTerminalCard[]; liveTerminals: Map<string, HerdrTerminal>; terminals?: CanvasTerminalsController; agents?: AgentController
}

type TabStripProps = Pick<SheetProps, 'walk' | 'groupId' | 'groupItems' | 'sheetTabGroup' | 'cards' | 'search' | 'card' | 'tabs' | 'canMerge' | 'attachedTerminals' | 'liveTerminals' | 'terminals' | 'moveTerminalToGroup'> & {
  id: string; sheetRef: RefObject<HTMLElement | null>; activeTerminalId: string | null; onSelectNoteTab: (path: string) => void; onSelectTerminalTab: (id: string) => void
}

function TabStrip({walk, groupId, groupItems, sheetTabGroup, cards, search, card, tabs, canMerge, attachedTerminals, liveTerminals, terminals, moveTerminalToGroup, id, sheetRef, activeTerminalId, onSelectNoteTab, onSelectTerminalTab}: TabStripProps) {
  const list = useRef<HTMLDivElement>(null)
  const add = card.tabHost ? tr('搜索并打开新标签页') : tr('设为标签区并搜索笔记')
  const tabDrag = useRef<{
    pointerId: number
    kind: 'note' | 'terminal'
    id: string
    address?: string
    title: string
    startX: number
    startY: number
    active: boolean
    ghost: HTMLDivElement | null
    hovered: CardDropTarget | null
  } | null>(null)
  const clearTabDrag = () => {
    const d = tabDrag.current
    if (!d) return
    if (d.hovered) d.hovered.el.removeAttribute(d.hovered.attr)
    d.ghost?.remove()
    tabDrag.current = null
  }
  useLayoutEffect(() => () => clearTabDrag(), [])
  useLayoutEffect(() => {
    const strip = list.current!, selected = strip.querySelector<HTMLElement>('[aria-selected=true]')?.parentElement
    if (!selected) return
    // Scroll only the strip. Scrolling canvas ancestors would offset the camera.
    const reveal = () => {
      const left = selected.offsetLeft, right = left + selected.offsetWidth
      if (left < strip.scrollLeft) strip.scrollLeft = left
      else if (right > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right - strip.clientWidth
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(strip)
    return () => observer.disconnect()
  }, [card.path, activeTerminalId, tabs.length, attachedTerminals.length])

  function onTabPointerDown(e: PointerEvent<HTMLButtonElement>, kind: 'note' | 'terminal', itemId: string, title: string, address?: string) {
    if (e.button !== 0 || tabDrag.current) return
    e.currentTarget.setPointerCapture(e.pointerId)
    tabDrag.current = {pointerId: e.pointerId, kind, id: itemId, address, title, startX: e.clientX, startY: e.clientY, active: false, ghost: null, hovered: null}
  }

  const rebindRemainingIfSolo = (removingPath: string) => {
    if (!attachedTerminals.length || !terminals || tabs.length !== 2) return
    const remaining = tabs.find((t) => t.path !== removingPath)
    if (!remaining || remaining.tabHost) return
    const remainingItems = groupItems.filter((c) => c.path !== removingPath).map((c) => (
      c.path === remaining.path ? {...c, tabGroup: undefined} : c
    ))
    const nextGroup = newTabGroup(remainingItems, remaining.path)
    if (nextGroup !== sheetTabGroup) terminals.rebindTabGroup(sheetTabGroup, nextGroup)
  }

  function findTabTarget(x: number, y: number, kind: 'note' | 'terminal'): CardDropTarget | null {
    const tab = findGroupTabAt(x, y)
    if (tab) return {el: tab, attr: 'data-drop-target'}
    const targetCard = kind === 'note' ? findCombinableCardAt(x, y, sheetRef.current) : findNoteCardAt(x, y, sheetRef.current)
    if (targetCard) return {el: targetCard, attr: 'data-tab-drop-target'}
    return null
  }

  function onTabPointerMove(e: PointerEvent<HTMLButtonElement>) {
    const d = tabDrag.current
    if (!d || d.pointerId !== e.pointerId) return
    if (!d.active) {
      if (Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 6) return
      d.active = true
      const ghost = document.createElement('div')
      ghost.className = 'tab-drag-ghost'
      ghost.textContent = d.title
      document.body.append(ghost)
      d.ghost = ghost
    }
    if (d.ghost) {
      d.ghost.style.transform = `translate3d(${Math.round(e.clientX + 12)}px,${Math.round(e.clientY + 12)}px,0)`
    }
    const next = findTabTarget(e.clientX, e.clientY, d.kind)
    if (d.hovered?.el !== next?.el || d.hovered?.attr !== next?.attr) {
      if (d.hovered) d.hovered.el.removeAttribute(d.hovered.attr)
      if (next) next.el.setAttribute(next.attr, 'true')
      d.hovered = next
    }
  }

  function onTabPointerEnd(e: PointerEvent<HTMLButtonElement>) {
    const d = tabDrag.current
    if (!d || d.pointerId !== e.pointerId) return
    const {active, kind, id: itemId, address} = d
    const target = active ? (findTabTarget(e.clientX, e.clientY, kind) ?? d.hovered) : null
    clearTabDrag()
    if (!active || e.type !== 'pointerup') return
    if (target) {
      if (target.el.dataset.groupId) {
        if (kind === 'note') {
          rebindRemainingIfSolo(itemId)
          walk.transfer([itemId], target.el.dataset.groupId, false, groupId)
        } else if (address && moveTerminalToGroup) {
          moveTerminalToGroup(address, target.el.dataset.groupId, groupId)
        }
        return
      }
      if (kind === 'note' && target.el.dataset.notePath) {
        rebindRemainingIfSolo(itemId)
        walk.mergeNoteIntoTabs(target.el.dataset.notePath, [itemId])
        return
      }
      if (kind === 'note' && target.el.dataset.terminalId && terminals) {
        const term = terminals.items.find((t) => t.id === target.el.dataset.terminalId)
        if (term) {
          if (tabs.length > 1) {
            rebindRemainingIfSolo(itemId)
            const detachedGroup = newTabGroup(groupItems, itemId)
            walk.detachTab(itemId, {x: term.x + Math.round(card.w / 2), y: term.y + 22})
            terminals.attachToTabGroup(term.id, detachedGroup)
          } else {
            walk.change(card.path, {x: term.x, y: term.y, w: Math.max(card.w, term.w), h: Math.max(card.h, term.h)})
            terminals.attachToTabGroup(term.id, sheetTabGroup)
          }
        }
        return
      }
      if (kind === 'terminal' && target.el.dataset.tabGroup) {
        terminals?.attachToTabGroup(itemId, target.el.dataset.tabGroup)
        return
      }
    }
    const sourceRect = sheetRef.current?.getBoundingClientRect()
    const outsideSource = !sourceRect ||
      e.clientX < sourceRect.left || e.clientX > sourceRect.right ||
      e.clientY < sourceRect.top || e.clientY > sourceRect.bottom
    if (outsideSource) {
      const pt = boardPointFromClient(e.clientX, e.clientY)
      if (kind === 'terminal') {
        terminals?.detachFromTabGroup(itemId, pt ?? undefined)
      } else if (tabs.length > 1) {
        rebindRemainingIfSolo(itemId)
        walk.detachTab(itemId, pt ?? undefined)
      }
    }
  }

  return (
    <div className="card-tab-strip">
      <div className="card-tabs" ref={list} role="tablist" aria-label={tr('笔记标签页')}
        onWheel={e => { if (!e.deltaX && !e.ctrlKey && !e.metaKey) e.currentTarget.scrollLeft += e.deltaY }}>
        {tabs.map(({path}, i) => {
          const note = cards.get(path), title = note?.title || path, selected = !activeTerminalId && path === card.path
          const detach = tr('将「{0}」分离为独立卡片', title), close = tr('关闭标签页「{0}」', title)
          return (
            <div className="card-tab" key={path} role="presentation" data-selected={selected}
              onAuxClick={e => { if (e.button === 1) { e.preventDefault(); rebindRemainingIfSolo(path); walk.close(path) } }}>
              <button role="tab" id={id + '-tab-' + i} aria-controls={id + '-panel-' + i} aria-selected={selected}
                tabIndex={selected ? 0 : -1} title={tr('{0} · 拖动可组合至其他笔记、分离到画布或迁至其他工作组', title)}
                onClick={() => onSelectNoteTab(path)}
                onPointerDown={(e) => onTabPointerDown(e, 'note', path, title)}
                onPointerMove={onTabPointerMove}
                onPointerUp={onTabPointerEnd}
                onPointerCancel={onTabPointerEnd}
                onLostPointerCapture={onTabPointerEnd}
                onKeyDown={e => {
                  if (e.altKey || e.metaKey || e.ctrlKey || !['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return
                  e.preventDefault()
                  const next = e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : (i + (e.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length
                  document.getElementById(id + '-tab-' + next)?.focus({preventScroll: true})
                  onSelectNoteTab(tabs[next].path)
                }}>
                <i className="note-dot" style={{background: note ? nodeColor(note) : 'var(--muted)'}} /><span>{title}</span>
              </button>
              {tabs.length > 1 && <button className="icon-button" aria-label={detach} title={detach} tabIndex={selected ? 0 : -1}
                onClick={() => { rebindRemainingIfSolo(path); walk.detachTab(path) }}><Icon name="detach" /></button>}
              <button className="icon-button close-tab" aria-label={close} title={close} tabIndex={selected ? 0 : -1}
                onClick={() => { rebindRemainingIfSolo(path); walk.close(path) }}><Icon name="close" /></button>
            </div>
          )
        })}
        {attachedTerminals.map((term) => {
          const live = liveTerminals.get(term.terminal)
          const title = live?.title || live?.name || term.title || term.terminal
          const selected = activeTerminalId === term.id
          const color = machineAccent(term.machine, !term.machine)
          const detach = tr('将终端「{0}」分离为独立卡片', title)
          const close = tr('移出终端「{0}」（保留后台进程）', title)
          return (
            <div className="card-tab card-tab-term" key={term.id} role="presentation" data-selected={selected}
              onAuxClick={e => { if (e.button === 1) { e.preventDefault(); terminals?.remove(term.id) } }}>
              <button role="tab" aria-selected={selected} tabIndex={selected ? 0 : -1}
                title={tr('{0} · 拖动可移出画布或迁至其他工作组', title)}
                onClick={() => onSelectTerminalTab(term.id)}
                onPointerDown={(e) => onTabPointerDown(e, 'terminal', term.id, title, term.terminal)}
                onPointerMove={onTabPointerMove}
                onPointerUp={onTabPointerEnd}
                onPointerCancel={onTabPointerEnd}
                onLostPointerCapture={onTabPointerEnd}>
                <i className="tab-term-icon" style={{color}}><Icon name="terminal" /></i>
                <span>{title}</span>
              </button>
              <button className="icon-button" aria-label={detach} title={detach} tabIndex={selected ? 0 : -1}
                onClick={() => terminals?.detachFromTabGroup(term.id)}><Icon name="detach" /></button>
              <button className="icon-button close-tab" aria-label={close} title={close} tabIndex={selected ? 0 : -1}
                onClick={() => terminals?.remove(term.id)}><Icon name="close" /></button>
            </div>
          )
        })}
      </div>
      {canMerge && <button className="icon-button" title={tr('收拢其他卡片')} aria-label={tr('收拢其他卡片')}
        onClick={() => walk.mergeUnpinnedIntoTabs(card.path)}><Icon name="layers" /></button>}
      <button className="icon-button" title={add} aria-label={add}
        onClick={() => { if (!card.tabHost) walk.toggleTabHost(card.path); search() }}><Icon name="plus" /></button>
    </div>
  )
}

type TabBodyProps = Pick<SheetProps, 'walk' | 'links' | 'revision' | 'cards' | 'search' | 'active'> & {
  path: string; selected: boolean; id?: string; index: number
}

// Keep visited editors and scroll positions alive while their tab is hidden.
const TabBody = memo(function TabBody({walk, links, revision, cards, search, active, path, selected, id, index}: TabBodyProps) {
  useLanguage()
  const body = useRef<HTMLDivElement>(null)
  const near = useNearCanvas(body, selected && !active)
  const visible = selected && (active || near)
  const [visited, setVisited] = useState(visible)
  if (visible && !visited) setVisited(true)
  const note = cards.get(path)
  const open = useCallback((to: string) => walk.open(to, path), [walk.open, path])
  return (
    <div ref={body} className="card-tab-body" hidden={!selected} role={id ? 'tabpanel' : undefined}
      id={id && id + '-panel-' + index} aria-labelledby={id && id + '-tab-' + index}>
      {(visible || visited) && (note ? <CardContent note={note} cards={cards} links={links} revision={revision} visible={visible} active={active} open={open} />
        : <div className="missing-card"><p>{tr('当前索引中找不到这篇笔记。')}</p><button className="text-button" onClick={() => search()}>{tr('搜索笔记')}</button></div>)}
    </div>
  )
})

const Sheet = memo(function Sheet({walk, groupId, groupItems, sheetTabGroup, links, revision, cards, organize, local, search, card, tabs, canMerge, active, onLive, onFocusNote, attachedTerminals, liveTerminals, terminals, agents, moveTerminalToGroup, jump}: SheetProps) {
  useLanguage()
  const desk = useDesk()
  const {path} = card, note = cards.get(path)
  const sheetRef = useRef<HTMLElement>(null)
  const id = useId(), tabbed = tabs.length > 1 || !!card.tabHost || attachedTerminals.length > 0
  const [activeTerminalId, setActiveTerminalId] = useState<string | null>(null)
  const [termDragOver, setTermDragOver] = useState(false)
  const focused = terminals?.activeId
  const lastJump = useRef<Walk['jump']>(null)
  useEffect(() => {
    // 定位已有笔记时切回正文，即使标签区之前显示的是终端。
    const locating = active && jump?.focusNote && jump.to === path && jump !== lastJump.current
    lastJump.current = jump
    if (locating) {
      setActiveTerminalId(null)
      onFocusNote?.()
      sheetRef.current?.focus({preventScroll: true})
      return
    }
    if (focused && attachedTerminals.some(t => t.id === focused)) setActiveTerminalId(focused)
    else if (activeTerminalId && !attachedTerminals.some(t => t.id === activeTerminalId)) setActiveTerminalId(null)
  }, [attachedTerminals, activeTerminalId, focused, active, path, jump, onFocusNote])
  const tabPaths = useMemo(() => tabs.map((t) => t.path), [tabs])
  const drop = useMemo<CardDropSpec>(() => ({
    find: (x, y) => {
      const tab = findGroupTabAt(x, y)
      if (tab) return {el: tab, attr: 'data-drop-target'}
      const targetCard = findCombinableCardAt(x, y, sheetRef.current)
      if (targetCard) return {el: targetCard, attr: 'data-tab-drop-target'}
      return null
    },
    commit: (el) => {
      if (el.dataset.groupId) {
        const targetGroupId = el.dataset.groupId
        walk.transfer(tabPaths, targetGroupId, false, groupId)
        if (moveTerminalToGroup) {
          for (const term of attachedTerminals) moveTerminalToGroup(term.terminal, targetGroupId, groupId)
        }
        return
      }
      if (el.dataset.notePath) {
        if (attachedTerminals.length && terminals && el.dataset.tabGroup && el.dataset.tabGroup !== sheetTabGroup) {
          terminals.rebindTabGroup(sheetTabGroup, el.dataset.tabGroup)
        }
        walk.mergeNoteIntoTabs(el.dataset.notePath, tabPaths)
        return
      }
      if (el.dataset.terminalId && terminals) {
        const term = terminals.items.find((t) => t.id === el.dataset.terminalId)
        if (term) {
          walk.change(card.path, {x: term.x, y: term.y, w: Math.max(card.w, term.w), h: Math.max(card.h, term.h)})
          terminals.attachToTabGroup(term.id, sheetTabGroup)
        }
      }
    },
  }), [walk, groupId, tabPaths, attachedTerminals, moveTerminalToGroup, terminals, sheetTabGroup, card.path, card.w, card.h])
  const frame = useCardDrag(sheetRef, card, noteLimits(card.w, card.h), (next) => walk.change(path, next), (next) => onLive(path, next), drop)

  const toggleSize = (el: HTMLElement) => {
    const area = tilingArea(el.closest('.global-plot')!)
    walk.toggleSize(path, area.width, area.height)
  }
  const [visited, setVisited] = useState(!card.minimized)
  if (!visited) { if (card.minimized) return null; setVisited(true) }
  const sizeLabel = card.originalSize ? tr('还原大小') : tr('展开阅读')
  const hostLabel = card.tabHost ? tr('取消标签区') : tr('设为标签区')
  const lockLabel = card.lockedSize && tr('已锁定平铺尺寸（{0}×{1}），点击取消锁定', card.w, card.h)
  const activeTerm = activeTerminalId ? attachedTerminals.find((t) => t.id === activeTerminalId) || null : null
  const activeTermLive = activeTerm ? liveTerminals.get(activeTerm.terminal) : undefined
  const headerTitle = activeTerm ? (activeTermLive?.title || activeTermLive?.name || activeTerm.title || activeTerm.terminal) : (note?.title || path)
  const selectCard = (target: EventTarget | null) => {
    if ((target as Element)?.closest('.card-tab-terminal,.card-tab-term')) return
    onFocusNote?.()
    if (!active && !(target as Element)?.closest('.card-handle button,.card-tab-strip')) walk.activate(path)
  }
  const selectNoteTab = (nextPath: string) => {
    setActiveTerminalId(null)
    onFocusNote?.()
    walk.switchTab(nextPath)
  }
  const selectTerminalTab = (tid: string) => {
    setActiveTerminalId(tid)
    terminals?.activate(tid)
  }

  return (
    <article ref={sheetRef} className="walk-card" data-note-path={path} data-tab-host={tabbed || undefined} data-tab-group={sheetTabGroup}
      tabIndex={active && jump?.focusNote ? -1 : undefined}
      data-tab-drop-target={termDragOver || undefined}
      aria-label={headerTitle} data-active={active || !!activeTerm} data-expanded={!!card.originalSize} hidden={!!card.minimized}
      style={frame.style} onPointerDownCapture={(e) => selectCard(e.target)} onFocusCapture={(e) => selectCard(e.target)}
      onDragOver={(e) => {
        if (!terminals || !e.dataTransfer.types.includes('application/x-wuwei-terminal')) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        if (!termDragOver) setTermDragOver(true)
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null) && termDragOver) setTermDragOver(false)
      }}
      onDrop={(e) => {
        setTermDragOver(false)
        const address = e.dataTransfer.getData('application/x-wuwei-terminal')
        if (!address || !terminals) return
        e.preventDefault()
        const srcGroup = e.dataTransfer.getData('application/x-wuwei-terminal-group') || undefined
        const targetTabGroup = sheetTabGroup
        const live = liveTerminals.get(address)
        if ((!live || (srcGroup && srcGroup !== groupId)) && agents) {
          void agents.bindTerminal(address, groupId).then((bound) => {
            if (srcGroup && srcGroup !== groupId) terminals.transferToGroup(address, groupId, srcGroup)
            void terminals.place({...bound, group_id: groupId}, undefined, targetTabGroup)
          }).catch(() => {})
          return
        }
        if (terminals.hasTerminal(address)) terminals.attachToTabGroup(address, targetTabGroup)
        else void terminals.place({...(live || {address}), group_id: groupId}, undefined, targetTabGroup)
      }}>
      <button className="open-sheet" aria-label={tr('放大阅读')} onClick={() => walk.locate(path)} />
      <div className="card-handle" onPointerDown={(e) => frame.down(e)} {...frame.bind} onDoubleClick={(e) => { if (!(e.target as Element).closest('button')) toggleSize(e.currentTarget) }}>
        {activeTerm ? (
          <i className="tab-term-icon" style={{color: machineAccent(activeTerm.machine, !activeTerm.machine)}}><Icon name="terminal" /></i>
        ) : (
          <i className="note-dot" style={{background: note ? nodeColor(note) : 'var(--muted)'}} />
        )}
        <h2 title={activeTerm ? [headerTitle, activeTerm.terminal, activeTerm.cwd].filter(Boolean).join(' · ') : (note?.node_type ? nodeTypeLabel(note.node_type) + ' · ' : '') + path}>{headerTitle}</h2>
        {!activeTerm && agents && note && <button className="icon-button" title={tr('发送笔记或选文到终端')} aria-label={tr('发送笔记或选文到终端')}
          onMouseDown={e => e.preventDefault()} onClick={() => {
            const sel = window.getSelection()
            const inside = sel && sheetRef.current?.contains(sel.anchorNode) && sheetRef.current?.contains(sel.focusNode)
            agents.shareNote(path, inside ? sel.toString() : '')
          }}><Icon name="terminal" /></button>}
        {lockLabel && <button className="icon-button card-size-lock" aria-pressed="true" aria-label={lockLabel} title={lockLabel}
          onClick={() => walk.toggleSizeLock(path)}><Icon name="lock" /></button>}
        <button className="icon-button tab-host" aria-label={hostLabel} title={hostLabel} aria-pressed={!!card.tabHost}
          onClick={() => walk.toggleTabHost(path)}><Icon name="tabs" /></button>
        <CardPin walk={walk} card={card} title={note?.title || path} />
        <button className="icon-button" aria-label={tr('移到工作组')} title={tr('移动或复制到工作组')} onClick={() => organize(path)}><Icon name="groups" /></button>
        <button className="icon-button" disabled={!note} aria-label={tr('查看局部关系')} title={tr('收起卡片，查看这篇笔记的局部关系')} onClick={() => local(path)}><Icon name="network" /></button>
        <button className="icon-button" aria-label={tr('最小化到 Dock')} title={tr('最小化到 Dock')} onClick={() => walk.minimize(path)}><Icon name="minus" /></button>
        <button className="icon-button" aria-label={sizeLabel} title={tr('{0} · 双击标题栏', sizeLabel)} onClick={(e) => toggleSize(e.currentTarget)}><Icon name={card.originalSize ? 'shrink' : 'expand'} /></button>
        <button className="icon-button close-card" aria-label={tr('关闭卡片')} title={tr('关闭卡片')} onClick={() => walk.close(path)}><Icon name="close" /></button>
      </div>
      {tabbed && (
        <TabStrip id={id} sheetRef={sheetRef} groupId={groupId} groupItems={groupItems} sheetTabGroup={sheetTabGroup} walk={walk} cards={cards} search={search} card={card} tabs={tabs} canMerge={canMerge}
          attachedTerminals={attachedTerminals} liveTerminals={liveTerminals} terminals={terminals} moveTerminalToGroup={moveTerminalToGroup}
          activeTerminalId={activeTerminalId} onSelectNoteTab={selectNoteTab} onSelectTerminalTab={selectTerminalTab} />
      )}
      {tabs.map((tab, i) => <TabBody key={tab.path} id={tabbed ? id : undefined} index={i} path={tab.path}
        selected={desk.groupId === groupId && !card.minimized && !activeTerminalId && tab.path === path} active={active && !activeTerminalId && tab.path === path} walk={walk} cards={cards} links={links} revision={revision} search={search} />)}
      {attachedTerminals.map((term) => {
        const live = liveTerminals.get(term.terminal)
        const title = live?.title || live?.name || term.title || term.terminal
        const selected = activeTerminalId === term.id
        return (
          <div key={term.id} className="card-tab-body card-tab-terminal" data-terminal-id={term.id} hidden={!selected}
            onPointerDownCapture={() => terminals?.activate(term.id)}>
            {term.status === 'ready' && term.generation ? (
              <HerdrScreen key={term.generation} id={term.id} generation={term.generation} live={live}
                reconnect={() => terminals?.reconnect(term)} rebuild={<RebuildTerminal card={term} reconnect={rebuild => terminals?.reconnect(term, rebuild)} />} autoFocus={selected && focused === term.id}
                save={(body) => desk.saveAINote({body, provider: `${term.machine || tr('本机')} · ${title}`})} />
            ) : (
              <div className="terminal-placeholder">
                <span>{term.status === 'connecting' ? tr('正在连接 Herdr 终端…') : term.error || tr('终端已断开')}</span>
                {term.status !== 'connecting' && <RebuildTerminal card={term} reconnect={rebuild => terminals?.reconnect(term, rebuild)} />}
                {term.status !== 'connecting' && (
                  <button type="button" className="plain-button" onClick={() => terminals?.reconnect(term)}>
                    <Icon name="refresh" />{tr('重新连接')}
                  </button>
                )}
              </div>
            )}
          </div>
        )
      })}
      <CardResizeHandles frame={frame} />
    </article>
  )
})

const GroupSheets = memo(
  function GroupSheets({board, group, liveTerminals, onLive}: {board: Board; group: Group; liveTerminals: Map<string, HerdrTerminal>; onLive: (id: string, rect: Rect | null) => void}) {
    const current = group.id === board.walk.group.id, [visited, setVisited] = useState(current)
    if (!visited) { if (!current) return null; setVisited(true) }
    const {walk, cards, links, revision, organize, local, search, terminals, agents, moveTerminalToGroup} = board
    const sheets = current ? walk.sheets : canvasLayout(group.walk).sheets
    const unpinned = group.walk.items.filter(c => !c.minimized && !c.pinned).length
    const groupTerms = terminals?.groups[group.id] || []
    return <div hidden={!current}>{sheets.map(({key, card, tabs}) => {
      const sheetGroup = sheetTabGroupId(group.walk.items, card)
      const attached = !card.minimized
        ? groupTerms.filter((t) => !t.minimized && t.tabGroup === sheetGroup)
        : []
      return (
        <Sheet key={key} groupId={group.id} groupItems={group.walk.items} sheetTabGroup={sheetGroup} card={card} tabs={tabs} active={current && walk.active === card.path} onLive={onLive}
          jump={group.walk.jump} onFocusNote={terminals?.deactivate}
          attachedTerminals={attached} liveTerminals={liveTerminals} terminals={terminals} agents={agents} moveTerminalToGroup={moveTerminalToGroup}
          canMerge={unpinned > tabs.filter(c => !c.pinned).length}
          walk={walk.commands} cards={cards} links={links} revision={revision} organize={organize} local={local} search={search} />
      )
    })}</div>
  },
  (prev, next) => prev.board === next.board || (
    prev.group === next.group &&
    prev.liveTerminals === next.liveTerminals &&
    prev.board.terminals?.groups[prev.group.id] === next.board.terminals?.groups[next.group.id] &&
    prev.board.walk.group.id !== prev.group.id &&
    next.board.walk.group.id !== next.group.id
  )
)

export const WalkLayer = memo(function WalkLayer({board, plane, overview = false, onCardInteract}: {
  board: Board; plane: RefObject<HTMLDivElement | null>; overview?: boolean; onCardInteract?: (active: boolean) => void
}) {
  const {groups, visible, canvasHops, active} = board.walk
  const visibleRef = useRef(visible)
  const liveTerminals = useMemo(() => new Map((board.agents?.herdr?.terminals || []).map((t) => [t.address, t])), [board.agents?.herdr?.terminals])
  const liveRects = useRef(new Map<string, Rect>()), wireEls = useRef(new Map<SVGPathElement, {from: string; to: string}>())
  const route = useCallback(() => {
    if (!wireEls.current.size) return
    // 非端点的卡片也会改变平铺列之间的走线路径。
    const rects = new Map(visibleRef.current.map(c => [c.path, liveRects.current.get(c.path) ?? c]))
    const obstacles = [...rects.values()]
    for (const [el, {from, to}] of wireEls.current) {
      const d = connector(rects.get(from)!, rects.get(to)!, obstacles)
      if (el.getAttribute('d') !== d) el.setAttribute('d', d)
    }
  }, [])
  const onLive = useCallback((path: string, rect: Rect | null) => {
    const wasActive = liveRects.current.size > 0
    if (rect) liveRects.current.set(path, rect); else liveRects.current.delete(path)
    const isActive = liveRects.current.size > 0
    if (isActive !== wasActive || isActive) onCardInteract?.(isActive)
    route()
  }, [route, onCardInteract])
  const wires = useMemo(() => {
    const edges = new Map<string, {from: string; to: string; both: boolean}>()
    for (const {from, to} of canvasHops) {
      const rev = edges.get(JSON.stringify([to, from]))
      if (rev) rev.both = true; else edges.set(JSON.stringify([from, to]), {from, to, both: false})
    }
    return Array.from(edges, ([key, edge]) => ({...edge, key, bind(el: SVGPathElement | null) {
      if (!el) return
      wireEls.current.set(el, edge)
      return () => { wireEls.current.delete(el) }
    }}))
  }, [canvasHops])
  useLayoutEffect(() => { visibleRef.current = visible; route() }, [visible, wires, route])

  return (
    <div ref={plane} className="walk-plane">
      <svg className="walk-wires" aria-hidden="true">
        <defs>
          <marker id="walk-arrow" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto-start-reverse"><path fill="var(--accent)" d="M0 0L10 5L0 10L2 5Z" /></marker>
          <marker id="walk-pin" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="7" markerHeight="7" markerUnits="userSpaceOnUse"><circle cx="5" cy="5" r="3.6" fill="var(--accent)" /></marker>
        </defs>
        {wires.map(({key, from, to, both, bind}) => (
          <path key={key} ref={bind} className="walk-edge" data-active={active === to || active === from} markerStart={both ? 'url(#walk-arrow)' : 'url(#walk-pin)'} markerEnd="url(#walk-arrow)" />
        ))}
      </svg>
      {groups.map((group) => <GroupSheets key={group.id} board={board} group={group} liveTerminals={liveTerminals} onLive={onLive} />)}
      {board.terminals && Object.entries(board.terminals.groups).map(([gid, cards]) => {
        const isCurrent = gid === board.terminals!.currentGroupId
        const groupObj = groups.find((g) => g.id === gid)
        const groupItems = groupObj?.walk.items || []
        const groupSheets = groupObj ? (gid === board.walk.group.id ? board.walk.sheets : canvasLayout(groupObj.walk).sheets) : []
        const visibleSheets = groupSheets.filter((s) => !s.card.minimized)
        const activeTabGroups = new Set(visibleSheets.map((s) => sheetTabGroupId(groupItems, s.card)))
        const tabHosts = visibleSheets.map((s) => ({
          tabGroup: sheetTabGroupId(groupItems, s.card),
          title: board.cards.get(s.card.path)?.title || s.card.path,
        }))
        return (
          <div key={gid} hidden={!isCurrent}>
            {cards.filter((card) => !card.tabGroup || !activeTabGroups.has(card.tabGroup)).map((card) => {
              const live = liveTerminals.get(card.terminal)
              return (
                <TerminalCanvasCard
                  key={card.id}
                  card={card}
                  liveTerm={live}
                  active={isCurrent && board.terminals!.activeId === card.id}
                  overview={overview}
                  otherGroups={groups.filter((g) => g.id !== gid)}
                  tabHosts={tabHosts}
                  onMove={(rect) => board.terminals!.move(card.id, rect)}
                  onMoveToGroup={board.moveTerminalToGroup ? (targetGroupId) => board.moveTerminalToGroup!(card.terminal, targetGroupId, gid) : undefined}
                  onAttachToTabGroup={(tabGroup) => board.terminals!.attachToTabGroup(card.id, tabGroup)}
                  onActivate={() => board.terminals!.activate(card.id)}
                  onToggleFullscreen={() => {
                    const plot = plane.current?.closest('.global-plot')
                    if (!plot) return
                    board.terminals!.toggleFullscreen(card.id, tilingArea(plot), board.walk.viewportCenter.current)
                  }}
                  onMinimize={() => board.terminals!.minimize(card.id)}
                  onRemove={() => board.terminals!.remove(card.id)}
                  onOpenPanel={() => {
                    if (board.agents) {
                      void board.agents.openTerminalInPanel(live || {address: card.terminal, machine: card.machine, title: card.title, program: card.program, cwd: card.cwd})
                    }
                  }}
                  onMoveToPanel={() => {
                    if (board.agents) {
                      void board.agents.openTerminalInPanel(live || {address: card.terminal, machine: card.machine, title: card.title, program: card.program, cwd: card.cwd})
                    }
                    board.terminals!.remove(card.id)
                  }}
                  onOpenHerdr={board.agents?.herdr?.app_available === false ? undefined : () => {
                    void agentApi.focusHerdr(card.terminal, 'focus').catch(() => {})
                  }}
                  onReconnect={rebuild => board.terminals!.reconnect(card, rebuild)}
                />
              )
            })}
          </div>
        )
      })}
      {board.kanban?.card}
    </div>
  )
})

export function computeTerminalTileRects(
  area: {width: number; height: number},
  noteBounds: Rect,
  termCount: number,
): Rect[] {
  if (termCount <= 0) return []
  const GAP = 14
  const x = Math.round(noteBounds.x + noteBounds.w + GAP)
  const y = Math.round(noteBounds.y)
  const w = Math.max(320, Math.round(area.width - noteBounds.w - GAP))
  const totalH = Math.max(240, Math.round(area.height))
  const rowH = Math.max(200, Math.floor((totalH - GAP * (termCount - 1)) / termCount))
  return Array.from({length: termCount}, (_, i) => ({
    x,
    y: y + i * (rowH + GAP),
    w,
    h: i === termCount - 1 ? totalH - i * (rowH + GAP) : rowH,
  }))
}

export function tileVisibleNotes(plot: Element, walk: Walk, terminals?: CanvasTerminalsController, kanban?: Board['kanban']) {
  const area = tilingArea(plot)
  const hostedTabGroups = new Set(walk.sheets.filter((s) => !s.card.minimized).map((s) => sheetTabGroupId(walk.items, s.card)))
  const visTerms = (terminals?.visible || []).filter((t) => !t.tabGroup || !hostedTabGroups.has(t.tabGroup))
  if (kanban?.rect) {
    const h = Math.max(248, area.height)
    const noteW = walk.visible.length ? Math.max(360, Math.floor(area.width * (visTerms.length ? .4 : .5))) : 0
    const w = Math.max(360, area.width - (noteW ? noteW + 14 : 0) - (visTerms.length ? Math.max(334, Math.round(area.width * .3)) : 0))
    const notes = noteW ? bounds(tileCards(walk, noteW, h).items.filter(c => !c.minimized)) : null
    const rect = {x: notes ? notes.x + notes.w + 14 : -w / 2, y: notes ? notes.y : -h / 2, w, h}
    if (notes) walk.tile(noteW, h)
    kanban.tile(rect)
    const taken = notes ? bounds([notes, rect]) : rect
    const termRects = computeTerminalTileRects(area, taken, visTerms.length)
    visTerms.forEach((t, i) => terminals!.move(t.id, termRects[i]))
    return
  }
  if (visTerms.length > 0 && walk.visible.length > 0 && area.width >= 760) {
    const GAP = 14
    const termW = Math.min(540, Math.max(360, Math.round(area.width * 0.34)))
    const noteW = Math.max(360, area.width - termW - GAP)
    const preview = tileCards(walk, noteW, area.height)
    const tiledNotes = preview.items.filter(c => !c.minimized)
    const noteBounds = tiledNotes.length
      ? bounds(tiledNotes)
      : {x: Math.round(-noteW / 2), y: Math.round(-area.height / 2), w: noteW, h: area.height}
    walk.tile(noteW, area.height)
    const termRects = computeTerminalTileRects(area, noteBounds, visTerms.length)
    visTerms.forEach((t, i) => {
      if (termRects[i]) terminals!.move(t.id, termRects[i])
    })
    return
  }
  walk.tile(area.width, area.height)
}

export function resizeFocusedNote(plot: Element, walk: Walk, path: string, delta: 1 | -1) {
  const area = tilingArea(plot)
  walk.resizeFocused(path, area.width, area.height, delta)
}

export function toggleFullscreenNote(plot: Element, walk: Walk, path: string) {
  const area = tilingArea(plot)
  walk.toggleSize(path, area.width, area.height)
}

export function toggleFullscreenTerminal(plot: Element, walk: Walk, terminals: CanvasTerminalsController, id: string) {
  const area = tilingArea(plot)
  terminals.toggleFullscreen(id, area, walk.viewportCenter.current)
}

export const WalkBar = memo(function WalkBar({board}: {board: Board}) {
  const leaderKey = useView(s => s.leaderKey)
  const keybindings = useView(s => s.keybindings)
  const {walk, terminals} = board, {visible, history, index} = walk
  const boardCount = Number(!!board.kanban?.rect)
  const tileCount = canvasLayout(walk).sheets.length + boardCount
  const visibleCount = visible.length + (terminals?.visible.length || 0) + boardCount
  if (!visibleCount && history.length < 2) return null
  const tileCombo = resolveShortcut('canvas.tile', keybindings)
  const backCombo = resolveShortcut('canvas.back', keybindings)
  const forwardCombo = resolveShortcut('canvas.forward', keybindings)
  const dockCombo = resolveShortcut('canvas.dockAll', keybindings)
  const tileText = formatCombo(tileCombo, leaderKey)
  return (
    <div className="walk-controls">
      {history.length > 1 && (
        <div className="walk-history" role="group" aria-label={tr('访问历史')}>
          <button className="icon-button" aria-label={tr('上一个访问的笔记')} aria-keyshortcuts={toAriaKeyShortcuts(backCombo, leaderKey)} title={withShortcutHint(tr('后退'), backCombo, leaderKey)} disabled={index <= 0} onClick={() => walk.step(-1)}><Icon name="left" /></button>
          <button className="icon-button" aria-label={tr('下一个访问的笔记')} aria-keyshortcuts={toAriaKeyShortcuts(forwardCombo, leaderKey)} title={withShortcutHint(tr('前进'), forwardCombo, leaderKey)} disabled={index >= history.length - 1} onClick={() => walk.step(1)}><Icon name="right" /></button>
        </div>
      )}
      {tileCount > 0 && (
        <button className="icon-button tile-all" aria-label={tr('平铺笔记卡片')} aria-keyshortcuts={toAriaKeyShortcuts(tileCombo, leaderKey)}
          title={tileText ? tr('平铺 {0} 张笔记卡片 ({1})', tileCount, tileText) : tr('平铺笔记卡片')}
          aria-description={tileText ? tr('平铺 {0} 张笔记卡片 ({1})', tileCount, tileText) : tr('平铺笔记卡片')}
          onClick={(e) => tileVisibleNotes(e.currentTarget.closest('.global-plot')!, walk, terminals, board.kanban)}>
          <Icon name="layoutGrid" />
        </button>
      )}
      {visibleCount > 0 && <button className="icon-button dock-all" aria-keyshortcuts={toAriaKeyShortcuts(dockCombo, leaderKey)} title={withShortcutHint(tr('将 {0} 张卡片收进 Dock', visibleCount), dockCombo, leaderKey)} aria-label={tr('全部收起到 Dock')}
        onClick={() => { walk.minimizeAll(); terminals?.minimizeAll(); board.kanban?.minimize() }}><Icon name="dock" /></button>}
    </div>
  )
})

export function WalkDock({board}: {board: Board}) {
  const {walk, cards, terminals} = board, collapsed = walk.group.dockCollapsed
  const leaderKey = useView(s => s.leaderKey)
  const keybindings = useView(s => s.keybindings)
  const restoreCombo = resolveShortcut('canvas.restoreAll', keybindings)
  const dockedTerminals = terminals?.docked || []
  const panel = board.kanban
  const count = walk.docked.length + dockedTerminals.length + Number(!!panel?.docked), label = collapsed ? tr('展开 Dock') : tr('折叠 Dock')
  return (
    <nav className="walk-dock" aria-label={tr('Dock，已收起 {0} 张卡片', count)}>
      <button className="dock-toggle" title={label} aria-label={label} aria-expanded={!collapsed} onClick={() => walk.setDockCollapsed(!collapsed)}><Icon name="layers" /><span>{count}</span><Icon name="down" /></button>
      <div className="dock-items" hidden={collapsed} onWheel={(e) => { if (!e.deltaX && !e.ctrlKey && !e.metaKey) e.currentTarget.scrollLeft += e.deltaY }}>
        {walk.docked.map(({path, pinned}) => {
          const note = cards.get(path), title = note?.title || path
          return (
            <div className="dock-item" key={path}>
              <button className="dock-note" data-dock-path={path} title={tr('{0}展开 · {1}', (pinned ? tr('已固定 · ') : ''), path)} aria-label={tr('展开 {0}', title)} onClick={() => walk.open(path)}>
                <i style={{color: note ? nodeColor(note) : 'var(--muted)'}}><Icon name={pinned ? 'pin' : 'file'} /></i><span>{title}</span>
              </button>
              <button className="dock-close" title={tr('关闭卡片')} aria-label={tr('关闭 {0}', title)} onClick={() => walk.close(path)}><Icon name="close" /></button>
            </div>
          )
        })}
        {panel?.docked && <div className="dock-item">
          <button className="dock-note" data-dock-board="true" aria-label={tr('展开 {0}', panel.name)} onClick={panel.restore}>
            <i><Icon name="kanban" /></i><span>{panel.name}</span>
          </button>
          <button className="dock-close" aria-label={tr('关闭看板')} onClick={panel.close}><Icon name="close" /></button>
        </div>}
        {dockedTerminals.map((card) => {
          const title = card.title || card.terminal
          const color = machineAccent(card.machine, !card.machine)
          return (
            <div className="dock-item" key={card.id}>
              <button className="dock-note" data-dock-terminal={card.id} title={tr('展开终端 · {0} · {1}', card.machine || tr('本机'), card.terminal)} aria-label={tr('展开终端 {0}', title)}
                onClick={() => terminals!.restore(card.id)}>
                <i style={{color}}><Icon name="terminal" /></i><span>{card.machine ? `${card.machine} · ` : ''}{title}</span>
              </button>
              <button className="dock-close" title={tr('移出画布（保留后台终端）')} aria-label={tr('移出终端 {0}', title)} onClick={() => terminals!.remove(card.id)}><Icon name="close" /></button>
            </div>
          )
        })}
      </div>
      {!collapsed && count > 1 && <button className="dock-restore" aria-label={tr('全部展开')} aria-keyshortcuts={toAriaKeyShortcuts(restoreCombo, leaderKey)} title={withShortcutHint(tr('全部展开并查看所有卡片'), restoreCombo, leaderKey)}
        onClick={() => { walk.restoreAll(); terminals?.restoreAll(); if (panel?.docked) panel.restore() }}><Icon name="expand" /><span>{tr('全部展开')}</span></button>}
    </nav>
  )
}

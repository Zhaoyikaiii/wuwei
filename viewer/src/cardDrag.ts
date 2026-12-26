import type {Rect} from './boardGeometry.ts'

export interface CardLimits {minW: number; maxW: number; minH: number; maxH: number}
export type ResizeCorner = 'nw' | 'ne' | 'sw' | 'se'
export const resizeCorners: readonly ResizeCorner[] = ['nw', 'ne', 'sw', 'se']
type Pointer = Pick<PointerEvent, 'clientX' | 'clientY' | 'pointerId'>

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))

export interface CardDropTarget {
  el: HTMLElement
  attr: 'data-drop-target' | 'data-tab-drop-target'
}

export function findCardDropTarget(x: number, y: number, source: HTMLElement | null,
  {groups = true, cards = true, terminals = false} = {}): CardDropTarget | null {
  // 一次命中测试同时查工作组和下层卡片。工作组始终优先。
  const hits = document.elementsFromPoint(x, y)
  if (groups) {
    for (const el of hits) {
      const tab = el.closest<HTMLElement>('.group-tab[data-group-id]')
      if (tab && tab.dataset.current !== 'true') return {el: tab, attr: 'data-drop-target'}
    }
  }
  if (cards) {
    const selector = terminals
      ? '.walk-card[data-note-path],.walk-card.terminal-card[data-terminal-id]'
      : '.walk-card[data-note-path][data-tab-group]'
    for (const el of hits) {
      const card = el.closest<HTMLElement>(selector)
      if (card && card !== source && !card.closest('[hidden]')) return {el: card, attr: 'data-tab-drop-target'}
    }
  }
  return null
}

export function highlightDrop(previous: CardDropTarget | null, next: CardDropTarget | null) {
  if (previous?.el === next?.el && previous?.attr === next?.attr) return previous
  if (previous) previous.el.removeAttribute(previous.attr)
  if (next) next.el.setAttribute(next.attr, 'true')
  return next
}

export function beginCardDrag(
  el: HTMLElement,
  rect: Rect,
  limits: CardLimits,
  start: Pointer,
  resize: boolean | ResizeCorner,
  onLive?: (next: Rect | null) => void,
  onHover?: (x: number, y: number) => void,
) {
  const corner: ResizeCorner | null = resize === true ? 'se' : resize || null
  const scale = el.getBoundingClientRect().width / el.offsetWidth
  const base = {x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.w), h: Math.round(rect.h)}
  const fromW = corner === 'nw' || corner === 'sw'
  const fromN = corner === 'nw' || corner === 'ne'
  let current = base, painted = base, frame: number | undefined
  let pointer = start
  let guide: HTMLDivElement | undefined

  function preview() {
    frame = undefined
    if (corner) {
      // 预览框和卡片共享画布坐标，正文和终端只在松手时重排。
      if (!guide) {
        guide = document.createElement('div')
        guide.className = 'card-resize-guide'
        guide.setAttribute('aria-hidden', 'true')
        el.parentElement!.append(guide)
      }
      guide.style.transform = `translate3d(${current.x}px,${current.y}px,0)`
      guide.style.width = current.w + 'px'
      guide.style.height = current.h + 'px'
      guide.dataset.size = `${current.w} × ${current.h}`
    } else {
      // 在移动卡片之前读取落点，避免先写样式再强制浏览器计算布局。
      onHover?.(pointer.clientX, pointer.clientY)
      if (painted === base) el.dataset.dragging = 'true'
      el.style.transform = `translate3d(${current.x}px,${current.y}px,0)`
    }
    painted = current
    onLive?.(current)
  }

  function move(e: Pointer) {
    pointer = e
    const dx = (e.clientX - start.clientX) / scale, dy = (e.clientY - start.clientY) / scale
    let next: Rect
    if (corner) {
      const w = Math.round(clamp(base.w + (fromW ? -dx : dx), limits.minW, limits.maxW))
      const h = Math.round(clamp(base.h + (fromN ? -dy : dy), limits.minH, limits.maxH))
      next = {
        x: fromW ? base.x + base.w - w : base.x,
        y: fromN ? base.y + base.h - h : base.y,
        w,
        h,
      }
    } else {
      next = {...base, x: Math.round(base.x + dx), y: Math.round(base.y + dy)}
    }
    if (next.x === current.x && next.y === current.y && next.w === current.w && next.h === current.h) return
    current = next
    frame ??= requestAnimationFrame(preview)
  }

  function cleanup() {
    if (frame !== undefined) cancelAnimationFrame(frame)
    if (painted !== base) {
      if (guide) guide.remove()
      else delete el.dataset.dragging
      onLive?.(null)
    }
  }

  function cancel() {
    cleanup()
    if (!corner && painted !== base) el.style.transform = `translate(${base.x}px,${base.y}px)`
  }

  function finish() {
    cleanup()
    if (current === base) return
    // The last input can arrive between the last paint and pointerup.
    if (corner) {
      if (current.x !== base.x || current.y !== base.y) el.style.transform = `translate(${current.x}px,${current.y}px)`
      if (current.w !== base.w) el.style.width = current.w + 'px'
      if (current.h !== base.h) el.style.height = current.h + 'px'
    } else el.style.transform = `translate(${current.x}px,${current.y}px)`
    return current
  }

  return {pointerId: start.pointerId, move, finish, cancel}
}

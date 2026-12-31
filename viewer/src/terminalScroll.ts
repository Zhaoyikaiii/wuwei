import type {IMarker, Terminal} from '@xterm/xterm'

// The remote screen can be taller than the panel. Put its rows and xterm's
// scrollback on ONE scroll axis, with a marker on the first visible line.
export function terminalScroll(t: Terminal, box: HTMLElement, grid: HTMLElement, control: boolean,
  onFollow: (following: boolean) => void) {
  const space = grid.parentElement!
  let following = true, top = 0, tail = 0, row = 0, scale = 1, inset = 0
  let buffer = t.buffer.active.type
  let anchor: IMarker | undefined, fraction = 0

  function cushionFor(b: typeof t.buffer.active) {
    if (!inset || !row || b.type !== 'normal') return 0
    return Math.max(0, Math.min(inset, Math.max(0, box.clientHeight - row * 3)))
  }
  function liveTarget(b: typeof t.buffer.active, cushion: number) {
    if (cushion > 0) {
      const desired = Math.max(0, (b.cursorY + 1) * row + cushion - box.clientHeight)
      const maxOffset = Math.max(0, b.cursorY * row - row)
      return Math.ceil(b.baseY * row + Math.min(desired, maxOffset))
    }
    return Math.ceil(b.baseY * row + Math.max(0, tail * row - box.clientHeight))
  }
  function pin() {
    anchor?.dispose()
    anchor = undefined
    const b = t.buffer.active
    if (!following && row && b.type === 'normal') {
      const line = Math.floor(top / row)
      fraction = top / row - line
      anchor = t.registerMarker(line - b.baseY - b.cursorY)
    }
  }
  function paint() {
    const b = t.buffer.active
    const start = Math.min(b.baseY, Math.floor(top / row))
    if (b.viewportY !== start) t.scrollToLine(start)
    const maxY = b.baseY * row
    const y = t.rows * row <= box.clientHeight ? Math.min(top, maxY) : start * row
    if (scale === 1) {
      const snapped = Math.round(y)
      grid.style.transform = snapped ? 'translateY(' + snapped + 'px)' : ''
    } else {
      grid.style.transform = 'translateY(' + y + 'px) scale(' + scale + ')'
    }
  }
  function scroll() {
    if (!row || box.scrollTop === top) return
    top = Math.max(0, box.scrollTop)
    const b = t.buffer.active
    const cushion = cushionFor(b)
    const limit = cushion > 0 ? liveTarget(b, cushion) : box.scrollHeight - box.clientHeight
    const atBottom = top >= limit - 1
    if (following !== atBottom) onFollow(following = atBottom)
    pin()
    paint()
  }
  function update() {
    if (!row) return
    // A drag can precede its scroll event. Capture it before changing geometry.
    scroll()
    const b = t.buffer.active
    if (buffer !== b.type) {
      buffer = b.type
      tail = 0
      anchor?.dispose()
      anchor = undefined
    }
    // TUIs move the cursor up for transient redraws. Only advance the tail.
    tail = Math.min(t.rows, Math.max(tail, b.cursorY + 1))
    const cushion = cushionFor(b)
    // Keep spare pixels below the grid so the final cursor row stays visible
    // and stays elevated above a mobile software keyboard when inset is set.
    const screen = Math.max(t.rows * row + cushion, box.clientHeight)
    const height = Math.ceil(b.baseY * row + screen) + 'px'
    if (space.style.height !== height) space.style.height = height
    const target = following ? liveTarget(b, cushion)
      : anchor ? (anchor.isDisposed ? 0 : (anchor.line + fraction) * row) : top
    if (Math.abs(target - box.scrollTop) >= 0.5) box.scrollTop = target
    top = Math.max(0, box.scrollTop)
    paint()
  }
  function follow(value: boolean) {
    if (following === value) return
    onFollow(following = value)
    pin()
    update()
  }
  function setBottomInset(px: number) {
    const next = Number.isFinite(px) && px > 0 ? Math.round(px) : 0
    if (inset === next) return
    inset = next
    update()
  }
  function layout(fit: boolean) {
    scale = fit && grid.offsetWidth ? Math.min(1, box.clientWidth / grid.offsetWidth) : 1
    row = grid.offsetHeight * scale / t.rows
    space.style.width = Math.ceil(grid.offsetWidth * scale) + 'px'
    update()
    return scale
  }
  function wheel(e: WheelEvent) {
    // Let the browser scroll the outer surface. Forward mouse reports only
    // when a full-screen program owns the wheel and there is no history.
    if (control && t.buffer.active.type === 'alternate' && box.scrollHeight <= box.clientHeight) return
    e.stopPropagation()
    if (e.deltaY < 0) follow(false)
  }
  box.addEventListener('scroll', scroll)
  box.addEventListener('wheel', wheel, {capture: true, passive: true})
  return {layout, follow, setBottomInset, update, dispose() {
    anchor?.dispose()
    box.removeEventListener('scroll', scroll)
    box.removeEventListener('wheel', wheel, true)
    space.style.height = space.style.width = grid.style.transform = ''
  }}
}

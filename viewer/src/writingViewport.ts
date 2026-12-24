import {repositionTooltips, tooltips, type EditorView} from '@codemirror/view'

// The canvas scales and clips its cards. Use the window (or the active native
// dialog) as CodeMirror's positioning root so a list can extend past a card.
export function completionLayer(mount: HTMLElement) {
  return tooltips({
    parent: mount.closest('dialog') ?? document.body,
    position: 'fixed',
    tooltipSpace() {
      const screen = window.visualViewport
      const left = screen?.offsetLeft ?? 0, top = screen?.offsetTop ?? 0
      return {
        left: left + 8, top: top + 8,
        right: left + (screen?.width ?? innerWidth) - 8,
        bottom: top + (screen?.height ?? innerHeight) - 8,
      }
    },
  })
}

type Bounds = {top: number; bottom: number}

// DOM rectangles are in screen pixels, whereas scrollTop uses unscaled pixels.
export function scrollDelta(panel: Bounds, caret: Bounds, height: number) {
  if (!height || panel.bottom <= panel.top) return 0
  const scale = (panel.bottom - panel.top) / height
  return (caret.top + caret.bottom - panel.top - panel.bottom) / (2 * scale)
}

export function centerLine(view: EditorView) {
  view.requestMeasure({
    key: centerLine,
    read(v) {
      const panel = v.dom.closest<HTMLElement>('.card-body-scroll') ?? v.scrollDOM
      const sel = v.state.selection.main
      if (!panel.style.getPropertyValue('--writing-inset') || v.root.activeElement !== v.contentDOM || !sel.empty) return undefined
      const caret = v.coordsAtPos(sel.head, sel.assoc || 1)
      if (!caret) return undefined
      return {panel, delta: scrollDelta(panel.getBoundingClientRect(), caret, panel.offsetHeight)}
    },
    write(result) {
      if (result && Math.abs(result.delta) > 1) {
        result.panel.scrollTop += result.delta
        repositionTooltips(view)
      }
    },
  })
}

// Reserve scroll space only for the duration of editing. Let the reader scroll
// freely while the caret is stationary, including when the menu scrolls.
export function followCaret(view: EditorView) {
  const panel = view.dom.closest<HTMLElement>('.card-body-scroll') ?? view.scrollDOM
  const resize = () => {
    const inset = Math.ceil(panel.clientHeight / 2)
    if (!inset) return
    const previous = writingInset(panel)
    if (inset !== previous) {
      // Keep the same text under the pointer until the caret is measured.
      const top = panel.scrollTop
      panel.style.setProperty('--writing-inset', inset + 'px')
      panel.scrollTop = top + inset - previous
    }
    centerLine(view)
  }
  resize()
  const observer = new ResizeObserver(resize)
  observer.observe(panel)
  const article = view.dom.closest('.reading')
  if (article) observer.observe(article)
  return () => {
    observer.disconnect()
    const top = panel.scrollTop - writingInset(panel)
    panel.style.removeProperty('--writing-inset')
    panel.scrollTop = Math.max(0, top)
  }
}

export function writingInset(panel: HTMLElement) {
  return parseFloat(panel.style.getPropertyValue('--writing-inset')) || 0
}

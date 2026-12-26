import type {Completion} from '@codemirror/autocomplete'
import {repositionTooltips, tooltips, type EditorView} from '@codemirror/view'

// 高亮器会把同一个代码块拆成多个 span。跨行选取时按整个选区的公共祖先判断。
export function selectedCodeBlock(range: Range) {
  const node = range.commonAncestorContainer
  return (node instanceof Element ? node : node.parentElement)?.closest('.reading-code')
}

// 格式栏高 36px，摘录栏预留 40px。窗口边缘放不下时，两栏在同侧分行显示。
export function selectionToolbarTops({top, bottom}: Pick<DOMRect, 'top' | 'bottom'>, height: number) {
  const above = top - 44, below = bottom + 8, limit = height - 48
  if (above < 8 && below + 48 <= limit) return {format: below, excerpt: below + 48}
  if (below > limit && above >= 56) return {format: above, excerpt: above - 48}
  return {format: Math.max(8, above), excerpt: Math.min(limit, below)}
}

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

// CodeMirror renders its own option list outside React.
const slashPaths: Record<string, string> = {
  heading: 'M3 5v14M13 5v14M3 12h10M16 13a2.5 2.5 0 1 1 4.2 1.8L16 19h5',
  todo: 'M5 3.5h14A1.5 1.5 0 0 1 20.5 5v14a1.5 1.5 0 0 1-1.5 1.5H5A1.5 1.5 0 0 1 3.5 19V5A1.5 1.5 0 0 1 5 3.5ZM7.5 12l3 3 6-6',
  bullet: 'M8.5 5.5H21M8.5 12H21M8.5 18.5H21M3 5.5h1M3 12h1M3 18.5h1',
  number: 'M10 7h11M10 17h11M3 5l1.5-1v6M3 10h3M2.5 15.5a2 2 0 1 1 3.4 1.4L2.5 20H6.5',
  quote: 'M3 13h6V6H3v7q0 4 5 5M14 13h6V6h-6v7q0 4 5 5',
  code: 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  table: 'M3 4h18v16H3zM3 9h18M3 14.5h18M10 9v11',
  divider: 'M2 12h4m4 0h4m4 0h4',
  meeting: 'M3 5h18v16H3zM3 10h18M7 3v4m10-4v4M7 15h3m4 0h3',
  journal: 'M6 3h14v18H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3ZM3 18a3 3 0 0 1 3-3h14M8 8h7',
  review: 'M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v5l3 2',
}

export function slashIcon(option: Completion) {
  if (option.type !== 'slash') return null
  const ns = 'http://www.w3.org/2000/svg'
  const icon = document.createElementNS(ns, 'svg')
  icon.setAttribute('aria-hidden', 'true')
  icon.setAttribute('viewBox', '0 0 24 24')
  icon.classList.add('slash-icon')
  const path = document.createElementNS(ns, 'path')
  path.setAttribute('d', slashPaths[option.detail!])
  icon.appendChild(path)
  return icon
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

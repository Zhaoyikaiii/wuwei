import type {Camera} from './graphDrawing.ts'
import {bounds, cardFitZoom, noteSize, type Rect} from './boardGeometry.ts'
import type {Card, Walk} from './useWalk.ts'

// The plot is already the space between the two sidebars. Keep the centre
// and the saved board geometry when a single unlocked note needs to reflow.
export function readingCard(card: Card, width: number, height: number) {
  if (card.lockedSize || card.originalSize) return card
  const w = Math.min(card.w, Math.max(noteSize.minW, width - 32))
  const h = Math.min(card.h, Math.max(noteSize.minH, height - 108))
  if (w === card.w && h === card.h) return card
  return {...card, w, h, x: card.x + (card.w - w) / 2, y: card.y + (card.h - h) / 2}
}

function headerHeight(plot: Element) {
  return plot.parentElement!.getBoundingClientRect().top - plot.getBoundingClientRect().top
}

// Corner overlays can cover a corner of a tile, but never reserve a whole row.
export function tilingArea(plot: Element) {
  const left = 12
  const top = Math.round(headerHeight(plot)) + (plot.parentElement!.querySelector('.scope-tools') ? 44 : 12)
  const controls = plot.querySelector<HTMLElement>('.canvas-toolbar')
  const bottom = controls ? controls.offsetTop - 10 : plot.clientHeight - 64
  return {left, top, bottom, width: plot.clientWidth - left - 12, height: bottom - top}
}

export function readingArea(plot: Element, cardWidth: number) {
  const {clientHeight: height, clientWidth: width} = plot
  const top = headerHeight(plot) + (width - cardWidth < 144 ? 72 : plot.parentElement!.querySelector('.scope-tools') ? 54 : 20)
  const controls = plot.querySelector<HTMLElement>('.canvas-toolbar')
  let bottom = controls ? controls.offsetTop - 14 : height - 74
  const mini = plot.querySelector<HTMLElement>('.minimap')
  if (mini?.offsetHeight && mini.offsetLeft <= (width + cardWidth) / 2 + 10) bottom = Math.min(bottom, mini.offsetTop - 14)
  const actions = plot.closest('.workspace-body')?.querySelector('.canvas-actions')?.getBoundingClientRect()
  const bounds = plot.getBoundingClientRect()
  if (actions && actions.right > bounds.left) bottom = Math.min(bottom, actions.top - bounds.top - 12)
  return {left: 16, top, bottom, width: width - 32, height: Math.max(80, bottom - top)}
}

export function cardCamera(plot: Element, rect: Rect & Pick<Card, 'originalSize'>, tiled = !!rect.originalSize) {
  const area = tiled ? tilingArea(plot) : readingArea(plot, rect.w)
  const zoom = cardFitZoom(area.width, area.height, rect.w, rect.h)
  // Keep the first row against the top edge even when minimum widths force a zoom-out.
  if (tiled) return {
    zoom,
    x: area.left - plot.clientWidth / 2 - rect.x * zoom,
    y: area.top - plot.clientHeight / 2 - rect.y * zoom,
  }
  return {
    zoom,
    x: area.left + (area.width - plot.clientWidth) / 2 - (rect.x + rect.w / 2) * zoom,
    y: (area.top + area.bottom - plot.clientHeight) / 2 - (rect.y + rect.h / 2) * zoom,
  }
}

export type CardAction = 'locate' | 'fit' | 'reset' | 'jump' | 'resize'

export function walkCamera(plot: Element, {visible, active, jump}: Pick<Walk, 'visible' | 'active' | 'jump'>, action: CardAction, peers: Rect[] = []) {
  if (action === 'jump' || action === 'resize') {
    if (!jump || (action === 'resize' && !jump.fit)) return
    action = jump.fit ? 'fit' : 'locate'
  }
  if (action === 'fit') {
    const cards = [...visible, ...peers]
    return cardCamera(plot, cards.length === 1 ? cards[0] : bounds(cards), jump?.tiled)
  }
  const current = visible.find(c => c.path === active)
  return current && cardCamera(plot, current)
}

// Keep the current passage visible as either side of the canvas moves.
// Pan only as far as necessary. Scale down only if the card itself is wider.
export function fitReadingWidth(camera: Camera, card: Rect, width: number) {
  const available = Math.max(1, width - 32)
  const zoom = Math.min(camera.zoom, available / card.w)
  const left = 16 - width / 2 - card.x * zoom
  const right = width / 2 - 16 - (card.x + card.w) * zoom
  const x = Math.max(left, Math.min(right, camera.x))
  return {x, y: camera.y * zoom / camera.zoom, zoom}
}

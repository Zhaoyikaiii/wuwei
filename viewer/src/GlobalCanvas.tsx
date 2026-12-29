import {tr} from './i18n.ts'
import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {layoutSteps} from './globalLayout'
import {milestone} from './performanceStats'
import {CanvasViews, type Drawing} from './canvasViews'
import {native} from './api'
import {geometry, initial, project, moveNode, hit, pixelRatio, drawMini, miniFrame, readPalette, type Point, type Camera} from './graphDrawing.ts'
import {graphRenderer} from './graphGL.ts'
import type {GlobalData} from './globalTypes'
import {Icon} from './Icon'
import {TerminalPicker} from './TerminalPicker'
import {WalkLayer, WalkBar, type Board} from './WalkLayer'
import {independentTerminals} from './TileControls'
import {OutlineHost} from './NoteOutline'
import {MarkRequest, MarkToolbar, type MarkTarget} from './Annotations'
import {AssistantTrigger} from './ReadingAssistant'
import {usePdfImport} from './PdfImport'
import {ExcerptProvider} from './ExcerptPicker'
import {GroupAnnotations} from './GroupAnnotations'
import {canvasPoint, canvasViewport} from './boardGeometry.ts'
import {fitReadingWidth, readingCard, cardCamera, walkCamera, type CardAction} from './boardViewport.ts'
import {stepCameraZoom, wheelZoom, zoomAround} from './cameraZoom'
import {useView} from './store'

interface Props extends GlobalData {
  markTarget?: MarkTarget; setMarkTarget: (target?: MarkTarget) => void
  canvasControls: ReactNode
  personalLauncher?: ReactNode
  board: Board; center: string | null; showGraph?: boolean; labels: boolean; minimap: boolean; grid?: boolean; motion: boolean
}
type Action = 'in' | 'out' | 'fit' | 'locate' | 'reset'
const noteScroller = '.card-content :is(.note-scroll,.source-editor .cm-scroller)'

// The navigation and sidebar sit outside the toolbar. Keep them clear of
// additional rows when the Dock or note annotations change its height.
function observeToolbar(toolbar: HTMLDivElement | null) {
  if (!toolbar) return
  const layout = toolbar.closest<HTMLElement>('.layout')
  if (!layout) return
  const observer = new ResizeObserver(([entry]) => {
    layout.style.setProperty('--aui-canvas-toolbar-height', entry.contentRect.height + 'px')
  })
  observer.observe(toolbar)
  return () => {
    observer.disconnect()
    layout.style.removeProperty('--aui-canvas-toolbar-height')
  }
}

function forwardNoteWheel(e: WheelEvent, target: Element, card: Element) {
  // Normally the browser scrolls the note, including nested code blocks.
  // The overview button and a wheel sequence latched to the stage have no
  // scrollable parent. Route only these two cases to the visible note.
  const overview = target.closest('.open-sheet')
  if (!overview && target === e.target) return
  const scroller = overview
    ? Array.from(card.querySelectorAll(noteScroller)).find(el => el.clientHeight)
    : target.closest(noteScroller)
  if (!scroller) return
  e.preventDefault()
  const unit = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : e.deltaMode === WheelEvent.DOM_DELTA_PAGE ? scroller.clientHeight : 1
  scroller.scrollBy(e.deltaX * unit, e.deltaY * unit)
}

// 关系图由 worker 计算。等待期间让卡片先响应平移与缩放，不缓存临时图。
const preview: Drawing = {graph: geometry([], []), edges: [], result: {
  xy: new Float32Array(), degree: new Uint32Array(), bounds: [0, 0, 0, 0],
}}
function planeTransform(c: Camera, width = 0, height = 0, moving = false) {
  const dpr = moving ? 1 : window.devicePixelRatio || 1
  const snap = (v: number, size: number) => {
    if (moving) return v
    const half = size / 2
    return Math.round((half + v) * dpr) / dpr - half
  }
  const x = snap(c.x, width), y = snap(c.y, height)
  return Math.abs(c.zoom - 1) < 1e-4 ? `translate(${x}px,${y}px)` : `translate(${x}px,${y}px) scale(${c.zoom})`
}

function createSnapshot({root, allGroups: groups}: Board['walk']) {
  const key = 'wuwei.camera.v1.' + root, store = () => (native ? localStorage : sessionStorage)
  let raw: string | null = null
  try { if (root) raw = store().getItem(key) } catch {}
  const views = new CanvasViews(groups, raw)
  return {
    views,
    save() {
      if (!root) return
      const next = views.serialize()
      if (next !== raw) try {
        store().setItem(key, next); raw = next
      } catch {}
    },
  }
}

function soloReader({walk, kanban, terminals, replies}: Board) {
  return walk.visible.length === 1 && !kanban?.rect && !terminals?.visible.length && !replies?.items.length
}

export default function GlobalCanvas(props: Props) {
  const {walk} = props.board
  const solo = soloReader(props.board)
  const [size, setSize] = useState<{width: number; height: number}>()
  useLayoutEffect(() => {
    const plot = walk.plot.current
    if (!plot || !solo) return
    const measure = () => setSize({width: plot.clientWidth, height: plot.clientHeight})
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(plot)
    return () => observer.disconnect()
  }, [walk.plot, solo])
  const board = useMemo(() => {
    if (!solo || !size) return props.board
    const source = walk.visible[0], card = readingCard(source, size.width, size.height)
    if (source === card) return props.board
    const sheets = walk.sheets.map(sheet => sheet.card === source ? {...sheet, card} : sheet)
    return {...props.board, walk: {...walk, visible: [card], sheets}}
  }, [props.board, walk, solo, size])
  // 缩略图和导航状态只在画布内部变化，避免摘录上下文触发所有已打开的笔记和 PDF 重绘。
  return <ExcerptProvider board={board}><CanvasViewport {...props} board={board} /></ExcerptProvider>
}

function CanvasViewport(props: Props) {
  const {nodes, edges, center, showGraph = true, labels, minimap, grid = false} = props
  const plane = useRef<HTMLDivElement>(null), zoomBtn = useRef<HTMLButtonElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null), surface = useRef<HTMLCanvasElement>(null)
  const mini = useRef<HTMLCanvasElement>(null)
  const {walk, cards} = props.board, {id, scope} = walk.group
  const pdfImport = usePdfImport(walk)
  const layer = center ? 'local' : scope.relation || nodes.length !== cards.size ? 'filtered' : 'global'
  const {views, save} = useMemo(() => createSnapshot(walk), [walk.root])
  const prevCards = useRef(cards), zoomPct = useRef(100)
  const lastBoardFocus = useRef(0)
  const panel = props.board.kanban
  const hasSheets = !!(walk.visible.length || panel?.rect)
  const hasVisibleCards = !!(hasSheets || props.board.terminals?.visible.length || props.board.replies?.items.length)
  const cached = useMemo(() => views.find(nodes, edges), [views, nodes, edges])
  const graph = useMemo(() => cached?.graph ?? geometry(nodes, edges), [cached, nodes, edges])
  const [layout, setLayout] = useState<Drawing | null>(null)
  const drawing = cached ?? (layout?.graph === graph ? layout : null)
  const busy = !drawing && !hasVisibleCards
  const [error, setError] = useState('')
  const [toolsOpen, setToolsOpen] = useState(false)
  const [mode, setMode] = useState<'cursor' | 'hand'>('cursor')
  const [overview, setOverview] = useState(false)
  const [markToolbar, setMarkToolbar] = useState<HTMLSpanElement | null>(null)
  const {markTarget, setMarkTarget} = props
  const markRequest = useMemo(() => ({
    target: markTarget?.group === id ? markTarget : undefined,
    open: walk.open, select: setMarkTarget, done: () => setMarkTarget(undefined), ask: props.board.agents?.askAboutMarks,
    shareNote: props.board.agents?.shareNote,
  }), [id, markTarget, setMarkTarget, walk.open, props.board.agents?.askAboutMarks, props.board.agents?.shareNote])
  const [minimapActive, setMinimapActive] = useState(false)
  const [navSignal, setNavSignal] = useState(0)
  const minimapTimer = useRef<number | undefined>(undefined)
  const minimapHover = useRef(false)
  const cardDragging = useRef(false)
  const live = useRef({...props, mode, grid, showGraph, hasVisibleCards})
  const controller = useRef<{update: () => void; action: (a: Action) => void; interacting: () => boolean; pointerDown: (e:PointerEvent) => void} | null>(null)
  const locate = useCallback(() => controller.current?.action('locate'), [])

  const revealMinimap = useCallback((hold = false) => {
    setMinimapActive(true)
    window.clearTimeout(minimapTimer.current)
    if (!hold && !minimapHover.current && !cardDragging.current) {
      minimapTimer.current = window.setTimeout(() => setMinimapActive(false), 1100)
    }
  }, [])
  const lastNavigation = useRef(-Infinity)
  const notifyNavigation = useCallback((hold = false) => {
    revealMinimap(hold)
    // Only deliberate navigation should publish a new camera. Resizing or
    // applying another device's view must not write the file back.
    window.dispatchEvent(new Event('wuwei:layout-changed'))
    // 同一串滚轮事件只需让目录退出阅读状态一次，避免广播每次指针移动。
    const now = performance.now()
    if (hold || now - lastNavigation.current > 120) setNavSignal(n => n + 1)
    lastNavigation.current = now
  }, [revealMinimap])
  const onCardInteract = useCallback((active: boolean) => {
    cardDragging.current = active
    // 拖动预览只改变卡片和连线，松手后由 walk.visible 更新缩略图。
    if (active) notifyNavigation(true)
    else revealMinimap(false)
  }, [notifyNavigation, revealMinimap])
  useEffect(() => () => window.clearTimeout(minimapTimer.current), [])

  const syncZoomUI = (z: number) => {
    const pct = Math.round(z * 100), previous = zoomPct.current
    if (pct === previous) return
    zoomPct.current = pct
    if (zoomBtn.current) zoomBtn.current.textContent = pct + '%'
    if ((pct < 50) !== (previous < 50)) setOverview(pct < 50)
  }

  useLayoutEffect(() => { if (prevCards.current !== cards) { prevCards.current = cards; views.invalidate(walk.allGroups) } }, [views, cards])
  useLayoutEffect(() => {
    for (const [key, cam] of walk.importedViews) views.remember(key, cam)
    views.prune(walk.allGroups); save()
  }, [views, save, id, walk.allGroups.length, walk.importedViews])
  useLayoutEffect(() => { live.current = {...props, mode, grid, showGraph, hasVisibleCards} })
  useLayoutEffect(() => { controller.current?.update() }, [center, mode, showGraph, labels, minimap, grid, walk.visible, walk.jump, walk.active, hasVisibleCards, props.board.replies?.items, panel?.rect, panel?.focus])

  useEffect(() => {
    let cancelled = false, timer: ReturnType<typeof setTimeout>, worker: Worker | undefined
    setError('')
    if (cached) return
    const input = {count: graph.count, ends: graph.ends}
    // 首次绘制大图会重建渲染器和指针监听。不要中断进行中的手势。
    const present = (result: Drawing['result']) => {
      if (cancelled) return
      if (cardDragging.current || controller.current?.interacting()) {
        timer = setTimeout(() => present(result), 100)
        return
      }
      setLayout({graph, edges, result})
    }
    const inSlices = () => {
      const steps = layoutSteps(input)
      const run = () => {
        if (cancelled) return
        try {
          const until = performance.now() + 8
          do { const part = steps.next(); if (part.done) return present(part.value) } while (performance.now() < until)
          timer = setTimeout(run, 0)
        } catch (e) { setError(String(e)) }
      }
      run()
    }
    try {
      worker = new Worker(new URL('assets/globalLayout.js', document.baseURI), {type: 'module'})
      worker.onmessage = ({data}) => { if (!cancelled) { worker?.terminate(); data.error ? setError(data.error) : present(data.layout) } }
      worker.onerror = (e) => { e.preventDefault(); worker?.terminate(); inSlices() }
      worker.postMessage(input)
    } catch { inSlices() }
    return () => { cancelled = true; worker?.terminate(); clearTimeout(timer) }
  }, [graph, cached, edges])

  useLayoutEffect(() => {
    if (busy) {
      canvas.current!.width = surface.current!.width = 0
      const waiting = views.camera(id) ?? initial()
      walk.viewportCenter.current = canvasViewport(waiting, canvas.current!.clientWidth, canvas.current!.clientHeight)
      if (plane.current) {
        plane.current.style.transform = planeTransform(waiting, canvas.current?.clientWidth || 0, canvas.current?.clientHeight || 0, false)
      }
      syncZoomUI(waiting.zoom)
      return
    }
    const el = canvas.current!, base = surface.current!, overviewCanvas = mini.current!, plot = el.parentElement!
    let palette = readPalette(el), origin: DOMRect, miniBox: DOMRect
    const {graph, result} = drawing ?? preview
    const scene = drawing ? views.enter(id, layer, drawing) : null
    const saved = scene?.view, restored = saved ?? views.resume(id)
    let p = saved?.p ?? project(result, el.clientWidth, el.clientHeight)
    let cam = restored?.cam ?? initial(), hover = -1, frame = 0, animation = 0
    let lastJump = restored?.lastJump ?? null, docked = saved?.docked ?? walk.docked.length
    const sheets = () => live.current.board.walk.visible
    const hasSheets = () => !!(sheets().length || live.current.board.replies?.items.length || live.current.board.kanban?.rect)
    const overviewSheets = () => {
      const {replies, kanban} = live.current.board
      const notes = replies?.items.length ? [...sheets(), ...replies.items] : sheets()
      return kanban?.rect ? [...notes, kanban.rect] : notes
    }
    const pin = () => graph.index.get(live.current.board.walk.active || live.current.center || '') ?? -1
    let pinned = saved?.pinned ?? (restored ? pin() : -1), space = false, destination: Camera | null = null, wheelZooming = false
    let timer: ReturnType<typeof setTimeout>, settleTimer: ReturnType<typeof setTimeout> | undefined, resizeTimer: number | undefined
    let drag: {start: Point; id: number; moved: boolean} | null = null, pinchScale = 1
    let settlingPan = false
    const points = new Map<number, Point>(), moved = saved?.moved ?? new Set<number>()

    const cardPlane = plane.current!
    let lastTransform = ''
    const moving = () => !!(animation || settleTimer || (drag?.moved && drag.id < 0))
    const applyPlane = () => {
      const inMotion = moving()
      // 只切换卡片层自身的样式。祖先选择器会让 WebKit 遍历所有卡片。
      cardPlane.toggleAttribute('data-camera-moving', inMotion && live.current.hasVisibleCards)
      if (!live.current.hasVisibleCards) return
      const transform = planeTransform(cam, p.width, p.height, inMotion)
      if (lastTransform === transform) return
      cardPlane.style.transform = transform
      lastTransform = transform
    }
    const stop = () => {
      cancelAnimationFrame(animation)
      animation = 0; destination = null; wheelZooming = false
      clearTimeout(settleTimer)
      settleTimer = undefined; settlingPan = false
    }
    const persist = () => { clearTimeout(timer); views.remember(id, destination ?? cam); save() }
    const schedule = () => { clearTimeout(timer); timer = setTimeout(persist, 350) }
    const local = (e: MouseEvent): Point => ({x: e.clientX - origin.left, y: e.clientY - origin.top})
    const cursor = () => {
      const next = drag?.moved ? 'grabbing' : space || live.current.mode === 'hand' ? 'grab' : live.current.showGraph && hover >= 0 ? 'pointer' : 'default'
      if (el.style.cursor !== next) el.style.cursor = next
    }

    function renderMini() {
      if (!drawing || !live.current.minimap) return
      const visible = live.current.showGraph, preview = visible && (resizeTimer !== undefined || (drag?.moved && drag.id >= 0))
      drawMini(overviewCanvas, graph, p, cam, overviewSheets(), palette, visible, miniBox, preview ? moved : undefined)
    }
    function render() {
      frame = 0
      const {showGraph, grid, hasVisibleCards, labels} = live.current, hovered = showGraph && hover >= 0
      walk.camera.current = {id, cam}
      walk.viewportCenter.current = canvasViewport(cam, p.width, p.height)
      renderMini()
      if (drawing) renderer.draw(p, cam, palette, {
        showGraph, focus: hovered ? hover : pinned, labels: labels && !hasSheets(),
        // Keep the optional dots quiet when hovering a graph behind a note.
        gridOpacity: !grid ? 0 : hasVisibleCards && hovered ? 0.24 / 0.76 : 1,
        dragging: !!drag?.moved && drag.id >= 0, moving: moving(), resizing: resizeTimer !== undefined,
        panning: settlingPan || (!!drag?.moved && drag.id < 0 && points.size === 1),
      })
      applyPlane()
      if (plot.dataset.hovered !== String(hovered)) plot.dataset.hovered = String(hovered)
      syncZoomUI(cam.zoom)
    }
    const draw = () => { if (!frame && !animation) frame = requestAnimationFrame(render) }
    const refreshTheme = () => { palette = readPalette(el); draw() }

    function move(next: Camera, animate = true) {
      stop(); schedule()
      if (!animate || !live.current.motion) {
        const zoomed = next.zoom !== cam.zoom
        cam = next
        // 触控板和缩略图的连续平移没有画布 pointerup，停稳后恢复原尺寸。
        if (!drag || zoomed) {
          settlingPan = !animate && !zoomed
          settleTimer = setTimeout(() => {
            settleTimer = undefined
            if (settlingPan || (renderer.fallback && live.current.showGraph)) draw()
            else applyPlane()
            settlingPan = false
          }, 120)
        }
        draw(); return
      }
      cancelAnimationFrame(frame); frame = 0
      destination = next
      const from = cam
      let start = 0
      const tick = (t: number) => {
        if (!start) start = t
        const v = 1 - (1 - Math.min(1, (t - start) / 175)) ** 3
        cam = {zoom: from.zoom + (next.zoom - from.zoom) * v, x: from.x + (next.x - from.x) * v, y: from.y + (next.y - from.y) * v}
        if (v < 1) animation = requestAnimationFrame(tick)
        else { cam = next; animation = 0; destination = null }
        render()
      }
      animation = requestAnimationFrame(tick)
    }
    const zoomLimits = () => (hasSheets() ? {min: 0.015, max: 3} : {min: 0.18, max: 24})
    function scale(factor: number, pt: Point, animate = false) {
      move(zoomAround(cam, factor, pt, p, zoomLimits()), animate)
    }
    function smoothScale(factor: number, pt: Point) {
      const base = wheelZooming && destination ? destination : cam
      const next = zoomAround(base, factor, pt, p, zoomLimits())
      if (!live.current.motion) { move(next, false); return }
      if (!wheelZooming && next.zoom === base.zoom && next.x === base.x && next.y === base.y) return
      if (!wheelZooming) stop()
      schedule()
      destination = next
      wheelZooming = true
      if (animation) return
      cancelAnimationFrame(frame); frame = 0
      let last = 0
      const tick = (now: number) => {
        if (!destination || !wheelZooming) { animation = 0; return }
        const dt = last ? now - last : 16
        last = now
        const step = stepCameraZoom(cam, destination, dt)
        cam = step.cam
        if (step.done) { animation = 0; destination = null; wheelZooming = false }
        render()
        if (!step.done) animation = requestAnimationFrame(tick)
      }
      animation = requestAnimationFrame(tick)
    }
    function frameCards(action: CardAction) {
      const {walk, terminals, replies, kanban} = live.current.board
      if (kanban?.rect && action === 'reset' && (!walk.visible.length || plot.querySelector('.kanban-sheet[data-active=true]'))) {
        return move(cardCamera(plot, kanban.rect))
      }
      const peers = [...independentTerminals(walk, terminals), ...(replies?.items ?? [])]
      if (kanban?.rect) peers.push(kanban.rect)
      const next = walkCamera(plot, walk, action, peers)
      if (next) move(next)
    }
    function revealNode(force: boolean) {
      if (!live.current.showGraph || pinned < 0) return
      const x = p.x[pinned] * cam.zoom, y = p.y[pinned] * cam.zoom
      if (force || Math.abs(x + cam.x) > p.width / 2 - 35 || Math.abs(y + cam.y) > p.height / 2 - 55) move({zoom: cam.zoom, x: -x, y: -y})
    }
    function update() {
      const w = live.current.board.walk
      const panel = live.current.board.kanban
      const focusBoard = panel?.focus && panel.focus !== lastBoardFocus.current
      lastBoardFocus.current = panel?.focus || 0
      const restore = w.restoreCamera.current
      const imported = w.importedViews.get(id)
      if (imported && w.group.id === id) {
        w.importedViews.delete(id)
        move(imported, false)
      } else if (restore?.id === id && w.group.id === id) {
        w.restoreCamera.current = undefined
        move(restore.cam, false)
      } else if (focusBoard && panel?.rect && !(w.jump !== lastJump && w.jump?.fit)) {
        move(cardCamera(plot, panel.rect))
      } else if (live.current.hasVisibleCards && w.jump !== lastJump) {
        hover = -1
        frameCards('jump')
      } else if (w.docked.length > docked && w.visible.length === 1 && !panel?.rect && !w.group.tiling && !independentTerminals(w, live.current.board.terminals).length) frameCards('locate')
      lastJump = w.jump
      docked = w.docked.length
      if (!live.current.showGraph) hover = -1
      const i = pin()
      if (i !== pinned) { hover = -1; pinned = i }
      // A previously empty plane needs the current camera before its first visible frame.
      applyPlane(); cursor(); draw()
    }
    let resizeFrame: number | undefined, ratio = pixelRatio()
    let readingView: {before: Camera; applied: Camera; path: string} | undefined
    function resize(restoring = false) {
      resizeFrame = undefined
      origin = el.getBoundingClientRect()
      const box = overviewCanvas.getBoundingClientRect(), dpr = pixelRatio()
      const sameMini = miniBox?.width === box.width && miniBox.height === box.height
      miniBox = box
      const w = el.clientWidth, h = el.clientHeight
      if (!w || !h || (w === p.width && h === p.height && sameMini && ratio === dpr)) return
      ratio = dpr
      if (w !== p.width || h !== p.height) {
        stop()
        const next = project(result, w, h), scaled = (c: Camera) => ({zoom: c.zoom, x: (c.x * w) / p.width, y: (c.y * h) / p.height})
        for (const i of moved) { next.x[i] = (p.x[i] * w) / p.width; next.y[i] = (p.y[i] * h) / p.height }
        const current = sheets().find(c => c.path === live.current.board.walk.active)
        if (readingView && (readingView.path !== current?.path || readingView.applied.x !== cam.x ||
          readingView.applied.y !== cam.y || readingView.applied.zoom !== cam.zoom)) readingView = undefined
        if (current && !live.current.board.walk.jump?.fit && (readingView || w < p.width)) {
          const before = readingView?.before ?? cam
          // A frame can arrive before React has committed the reflowed sheet.
          const card = soloReader(live.current.board) ? readingCard(current, w, h) : current
          cam = fitReadingWidth(before, card, w)
          readingView = {before, applied: {...cam}, path: current.path}
        } else if (!hasSheets()) cam = scaled(cam)
        p = next; schedule()
        if (!restoring) {
          clearTimeout(resizeTimer)
          resizeTimer = window.setTimeout(() => {
            resizeTimer = undefined
            if (!drag && !moving()) {
              if (live.current.hasVisibleCards) frameCards('resize')
              else revealNode(false)
            }
            draw()
          }, 150)
        }
      }
      if (!restoring && !animation) { cancelAnimationFrame(frame); render() }
    }
    const queueResize = () => { resizeFrame ??= requestAnimationFrame(() => resize()) }
    function action(a: Action) {
      hover = -1
      notifyNavigation(false)
      if (a === 'fit' && live.current.hasVisibleCards) return frameCards(a)
      if (a === 'reset' && live.current.board.kanban?.rect) return frameCards('reset')
      if (a === 'reset' && !sheets().length && live.current.board.replies?.items.length) return frameCards('fit')
      if (sheets().length && (a === 'reset' || a === 'locate')) return frameCards(a)
      if (a === 'fit' || a === 'reset') {
        if (a === 'reset') { moved.clear(); p = project(result, p.width, p.height) }
        const next = initial()
        for (const i of moved) next.zoom = Math.min(next.zoom, Math.max(0.18, (p.width / 2 - 20) / Math.max(1, Math.abs(p.x[i]))), Math.max(0.18, (p.height / 2 - 30) / Math.max(1, Math.abs(p.y[i]))))
        move(next)
      } else if (a === 'locate') revealNode(true)
      else scale(a === 'in' ? 1.3 : 1 / 1.3, {x: p.width / 2, y: p.height / 2}, true)
    }

    const evs = new AbortController(), opt = {signal: evs.signal}
    const renderer = graphRenderer(base, el, graph, draw, evs.signal)
    el.addEventListener('dblclick', (e) => {
      const pt = local(e)
      if (!space && live.current.mode === 'cursor' && (!live.current.showGraph || hit(p, cam, pt, 4) < 0)) live.current.board.create(canvasPoint(cam, pt.x - p.width / 2, pt.y - p.height / 2))
    }, opt)
    function pointerDown(e: PointerEvent) {
      if (e.button > 1) return
      const redraw = hover >= 0 || moving()
      el.focus({preventScroll: true}); stop(); el.setPointerCapture(e.pointerId)
      const start = local(e)
      points.set(e.pointerId, start)
      if (points.size > 1) notifyNavigation(true)
      drag = {start, id: !live.current.showGraph || space || e.button === 1 || live.current.mode === 'hand' ? -1 : hit(p, cam, start, e.pointerType === 'touch' ? 10 : 4), moved: points.size > 1}
      if (hover !== drag.id || points.size > 1) hover = -1
      cursor()
      if (redraw) draw()
    }
    el.addEventListener('pointerdown', pointerDown, opt)
    el.addEventListener('pointermove', (e) => {
      if (!drag && moving()) return
      const pos = local(e), prev = points.get(e.pointerId)
      if (!prev || !drag) {
        if (!drag && e.pointerType !== 'touch') {
          const next = !live.current.showGraph || space || live.current.mode === 'hand' ? -1 : hit(p, cam, pos, 4)
          if (next !== hover) { hover = next; cursor(); draw() }
        }
        return
      }
      const dx = pos.x - prev.x, dy = pos.y - prev.y
      if (!drag.moved && Math.hypot(pos.x - drag.start.x, pos.y - drag.start.y) < 4) return
      if (!drag.moved) notifyNavigation(true)
      drag.moved = true; points.set(e.pointerId, pos)
      if (points.size > 1) {
        const other = [...points.values()].find((q) => q !== pos)!
        const before = Math.hypot(other.x - prev.x, other.y - prev.y), after = Math.hypot(other.x - pos.x, other.y - pos.y)
        if (before > 0) scale(after / before, {x: (prev.x + other.x) / 2, y: (prev.y + other.y) / 2})
        cam.x += dx / 2; cam.y += dy / 2; drag.id = -1
      } else if (drag.id >= 0) {
        moveNode(p, drag.id, dx / cam.zoom, dy / cam.zoom)
        moved.add(drag.id); hover = drag.id
      } else { cam.x += dx; cam.y += dy; schedule() }
      cursor(); draw()
    }, opt)
    const up = (e: PointerEvent) => {
      if (!points.delete(e.pointerId) || points.size || !drag) return
      const {id: nodeId, moved: wasMoved} = drag
      drag = null; hover = -1; cursor(); draw()
      if (wasMoved) revealMinimap(false)
      if (!wasMoved && e.type === 'pointerup' && !space && live.current.mode === 'cursor' && e.button === 0 && live.current.showGraph && nodeId >= 0) {
        const {walk, replies} = live.current.board
        const path = graph.nodes[nodeId].path
        if (replies?.items.length) replies.openSource(path)
        else walk.open(path, undefined, {x: p.x[nodeId], y: p.y[nodeId]})
      }
    }
    const leave = () => { if (!drag) { hover = -1; cursor(); draw() } }
    el.addEventListener('pointerleave', leave, opt)
    el.addEventListener('pointerup', up, opt)
    el.addEventListener('pointercancel', up, opt)
    el.addEventListener('lostpointercapture', up, opt)
    plot.addEventListener('wheel', (e) => {
      if (e.defaultPrevented) return
      if (!e.ctrlKey && !e.metaKey) {
        const target = e.target === el && live.current.hasVisibleCards
          ? document.elementFromPoint(e.clientX, e.clientY) : e.target
        if (target !== el) {
          if (!(target instanceof Element)) return
          const card = target.closest('.walk-card')
          if (!card) return
          if (wheelZooming) { stop(); schedule(); draw() }
          forwardNoteWheel(e, target, card)
          return
        }
      }
      e.preventDefault(); hover = -1; cursor(); notifyNavigation(false)
      if (!e.ctrlKey && !e.metaKey && (e.deltaX || e.shiftKey)) return move({...cam, x: cam.x - (e.deltaX || e.deltaY), y: cam.y - (e.deltaX ? e.deltaY : 0)}, false)
      const {factor, smooth} = wheelZoom(e)
      if (factor === 1) return
      if (smooth) smoothScale(factor, local(e))
      else scale(factor, local(e))
    }, {...opt, passive: false})
    for (const kind of ['gesturestart', 'gesturechange']) plot.addEventListener(kind, (ev) => {
      const g = ev as MouseEvent & {scale: number}
      if (!(g.scale > 0)) return
      ev.preventDefault()
      notifyNavigation(false)
      if (ev.type === 'gesturestart') { hover = -1; cursor(); draw() }
      if (ev.type === 'gesturechange') scale(g.scale / pinchScale, local(g))
      pinchScale = g.scale
    }, {...opt, passive: false})
    const key = (e: KeyboardEvent) => {
      if (e.type === 'keyup') { if (e.code === 'Space') { space = false; delete plot.dataset.space; cursor() } return }
      const inField = !!(document.querySelector('dialog[open], .popover') || (e.target instanceof HTMLElement && e.target.closest('input,select,textarea,[contenteditable],.herdr-screen[data-control=true],.personal-panel')))
      if (inField || e.isComposing || e.defaultPrevented) return
      if (e.altKey || e.ctrlKey || e.metaKey) return
      if (e.code === 'Space' && useView.getState().leaderKey !== 'Space') {
        if (e.target instanceof HTMLButtonElement && e.target.matches(':focus-visible')) return
        e.preventDefault(); space = true; plot.dataset.space = 'true'; hover = -1; cursor(); draw()
      } else if (e.key === '=' || e.key === '+') action('in')
      else if (e.key === '-') action('out')
      else if (e.key === '0') action('fit')
      else if (e.key.toLowerCase() === 'v') setMode('cursor')
      else if (e.key.toLowerCase() === 'h') setMode('hand')
      else if (e.key.toLowerCase() === 'f') action((live.current.showGraph && pinned >= 0) || sheets().length ? 'locate' : 'fit')
      else if (e.key === 'Enter' && live.current.showGraph && pinned >= 0 && e.target === el) live.current.board.local(graph.nodes[pinned].path)
    }
    window.addEventListener('keydown', key, opt)
    window.addEventListener('keyup', key, opt)
    window.addEventListener('blur', () => { space = false; delete plot.dataset.space; points.clear(); drag = null; leave() }, opt)
    window.addEventListener('pagehide', persist, opt)
    const navMini = (e: PointerEvent) => {
      if (e.type === 'pointerdown') { overviewCanvas.setPointerCapture(e.pointerId); notifyNavigation(true) }
      else if (e.type === 'pointerup' || e.type === 'pointercancel') { revealMinimap(false); return }
      else if (!overviewCanvas.hasPointerCapture(e.pointerId)) return
      const {left, top, width, height} = miniBox, {unit, cx, cy} = miniFrame(p, width, height, overviewSheets())
      move({zoom: cam.zoom, x: (-(e.clientX - left - width / 2) / unit - cx) * cam.zoom, y: (-(e.clientY - top - height / 2) / unit - cy) * cam.zoom}, false)
    }
    overviewCanvas.addEventListener('pointerdown', navMini, opt)
    overviewCanvas.addEventListener('pointermove', navMini, opt)
    overviewCanvas.addEventListener('pointerup', navMini, opt)
    overviewCanvas.addEventListener('pointercancel', navMini, opt)
    const ro = new ResizeObserver(queueResize); ro.observe(el); ro.observe(overviewCanvas)
    window.addEventListener('resize', queueResize, opt)
    const theme = new MutationObserver(refreshTheme); theme.observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme', 'data-palette', 'class']})
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', refreshTheme, opt)
    controller.current = {action, update, pointerDown, interacting: () => !!drag || moving()}
    if (!drawing) el.width = base.width = 0
    resize(true); update(); cancelAnimationFrame(frame); render()
    milestone(walk.root, 'canvas')
    if (drawing) milestone(walk.root, 'graph')
    return () => {
      persist()
      if (scene) scene.view = {p, cam: destination ?? cam, moved, lastJump, docked, pinned}
      else views.defer(id, lastJump)
      cardPlane.removeAttribute('data-camera-moving')
      delete plot.dataset.space; delete plot.dataset.hovered; controller.current = null
      evs.abort(); ro.disconnect(); theme.disconnect(); cancelAnimationFrame(frame)
      if (resizeFrame !== undefined) cancelAnimationFrame(resizeFrame)
      clearTimeout(resizeTimer); stop(); renderer.dispose()
    }
  }, [drawing, busy, views, save, id, layer])

  const control = (act: Action, icon: string, title: string) => (
    <button title={title} aria-label={title} disabled={busy} onClick={() => controller.current?.action(act)}><Icon name={icon} /></button>
  )
  return (
    <div className="global-plot" ref={walk.plot} {...pdfImport.drop} data-graph={showGraph} data-reading={hasVisibleCards} data-overview={overview} data-mode={mode} data-busy={busy} aria-busy={busy}
      onPointerDownCapture={e => {
        // A hand drag pans the canvas without activating or editing the note.
        if ((mode !== 'hand' && !e.currentTarget.dataset.space) || e.button > 1 ||
            !(e.target instanceof Element) || !e.target.closest(noteScroller)) return
        e.preventDefault()
        e.stopPropagation()
        controller.current?.pointerDown(e.nativeEvent)
      }}>
      <canvas className="global-gl" ref={surface} aria-hidden="true" />
      <canvas className="global-stage" width={0} tabIndex={-1} ref={canvas} role="img" aria-label={showGraph ? tr('{0} 个节点、{1} 条关系的图谱', nodes.length, edges.length) : tr('无限画布')} />
      <OutlineHost locate={locate} card={walk.visible.find((c) => c.path === walk.active)} navSignal={navSignal} overview={overview}>
        <MarkRequest value={markRequest}>
          <MarkToolbar value={overview || props.board.terminals?.activeId ? null : markToolbar}>
            <WalkLayer board={props.board} plane={plane} overview={overview} onCardInteract={onCardInteract} />
          </MarkToolbar>
        </MarkRequest>
      </OutlineHost>
      {(busy || error || pdfImport.progress) && <div className="global-progress" role={error ? 'alert' : 'status'}>{error || pdfImport.progress || tr('正在布局…')}</div>}
      <div className="canvas-toolbar" ref={observeToolbar}>
        <div className="canvas-controls" data-open={toolsOpen} onKeyDown={event => {
          if (event.key === 'Escape' && !event.defaultPrevented && toolsOpen) {
            event.currentTarget.querySelector<HTMLButtonElement>('.canvas-more')?.focus()
            setToolsOpen(false)
          }
        }}>
          <button type="button" className="icon-button canvas-more" aria-label={tr('画布工具')} aria-expanded={toolsOpen}
            onClick={() => setToolsOpen(!toolsOpen)}><Icon name="more" /></button>
          <div className="global-camera" role="toolbar" aria-label={tr('画布工具')}>
            <span>
              <button title={tr('选择与拖动节点 (V)')} aria-label={tr('选择节点')} aria-pressed={mode === 'cursor'} onClick={() => setMode('cursor')}><Icon name="cursor" /></button>
              <button title={tr('平移画布 (H)')} aria-label={tr('平移画布')} aria-pressed={mode === 'hand'} onClick={() => setMode('hand')}><Icon name="hand" /></button>
            </span>
            <span className="canvas-mark-tools" ref={setMarkToolbar} />
            <span className="canvas-zoom" hidden={hasVisibleCards && !overview}>
              {control('out', 'minus', tr('缩小画布'))}
              <button ref={zoomBtn} className="zoom-value" title={hasSheets ? tr('恢复阅读比例') : tr('重置缩放和节点位置')} disabled={busy} onClick={() => controller.current?.action('reset')}>100%</button>
              {control('in', 'plus', tr('放大画布'))}
              {control('fit', 'fit', hasVisibleCards ? tr('查看所有卡片') : tr('适应全图'))}
              {(showGraph ? (center || walk.active) : !!(walk.visible.length && walk.active)) && control('locate', 'focus', tr('定位选中笔记'))}
            </span>
          </div>
          <div className="canvas-tools">
            {pdfImport.button}
            {props.board.agents && props.board.terminals && (
              <TerminalPicker walk={walk} notes={cards} move={props.board.moveTerminalToGroup} agents={props.board.agents} terminals={props.board.terminals} />
            )}
            {props.board.agents && <AssistantTrigger controller={props.board.agents} />}
            {!!walk.items.length && <GroupAnnotations key={walk.root + '\0' + id} board={props.board} select={setMarkTarget} />}
            {props.canvasControls}
            <WalkBar board={props.board} />
          </div>
          {props.personalLauncher}
        </div>
      </div>
      <div className="minimap" hidden={!minimap || !drawing} data-visible={minimapActive}
        onPointerEnter={() => { minimapHover.current = true; window.clearTimeout(minimapTimer.current) }}
        onPointerLeave={() => { minimapHover.current = false; revealMinimap(false) }}>
        <canvas ref={mini} aria-label={tr('图谱导航缩略图')} title={tr('点击或拖动，快速定位')} />
      </div>
    </div>
  )
}

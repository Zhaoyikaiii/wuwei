import {createContext, useCallback, useMemo, useRef, useState, type DragEvent} from 'react'
import type {PersonalChatMessage} from './api'
import {bounds, canvasPoint, place, placeInView, type Rect} from './boardGeometry'
import {cardCamera, readingArea} from './boardViewport'
import {useDesk} from './desk'
import {tr} from './i18n'
import {Icon} from './Icon'
import {PersonalActivity, workspaceResult} from './PersonalActivity'
import {Markdown, OpenNote} from './PersonalCards'
import type {Walk} from './useWalk'
import {CardResizeHandles, useCardDrag} from './WalkLayer'

type Reply = Rect & {group: string; id: string; message: PersonalChatMessage}
type CanvasActions = {
  items: Reply[]
  placeReply: (message: PersonalChatMessage) => void
  dragReply: (message?: PersonalChatMessage) => void
  clear: () => void
}

export const PersonalCanvas = createContext<CanvasActions | undefined>(undefined)

// Replies stay in this tab. Never put chat text in portable groups or vault snapshots.
export function usePersonalCanvas(walk: Walk, terminals: Rect[]) {
  const {root, group} = walk
  const drag = useRef<PersonalChatMessage | undefined>(undefined)
  const [state, set] = useState<{root: string; cards: Reply[]}>({root, cards: []})
  if (root !== state.root) set({root, cards: []})
  const items = useMemo(() => state.cards.filter(c => c.group === group.id), [state.cards, group.id])
  const clear = useCallback(() => set(s => s.root === root && s.cards.length ? {root, cards: []} : s), [root])
  const remove = (reply: Reply) => set(s => ({...s, cards: s.cards.filter(c => c !== reply)}))
  const raise = (reply: Reply, rect?: Rect) => set(s => {
    if (!s.cards.includes(reply) || (!rect && s.cards.at(-1) === reply)) return s
    return {...s, cards: [...s.cards.filter(c => c !== reply), rect ? {...reply, ...rect} : reply]}
  })

  function frame(rect: Rect, neighbor?: Rect) {
    const plot = document.querySelector('.global-plot')
    if (!plot) return
    const pair = neighbor && cardCamera(plot, bounds([neighbor, rect]))
    const cam = pair && pair.zoom >= 0.75 ? pair : cardCamera(plot, rect)
    walk.restoreCamera.current = {id: group.id, cam}
  }

  function size(note: boolean, message?: PersonalChatMessage) {
    const plot = document.querySelector('.global-plot')
    const area = plot && readingArea(plot, 400)
    const w = Math.max(276, Math.min(400, area?.width ?? 400))
    const compact = !note && !!message && !message.agents?.length && !message.tasks?.length &&
      !message.sources?.length && !message.drafts?.length && !message.error &&
      !message.content.includes('\n') && message.content.length <= 80
    const cap = note ? 470 : compact ? 144 : 360
    const h = Math.max(note ? 224 : 144, Math.min(cap, area?.height ?? cap))
    return {w, h}
  }

  function nextFrame(note: boolean, message?: PersonalChatMessage) {
    const {w, h} = size(note, message)
    const peers = [...walk.visible, ...terminals, ...items]
    const view = walk.viewportCenter.current
    let rect = placeInView(peers, w, h, view)
    const covered = peers.find(c => c.x < rect.x + w && c.x + c.w > rect.x && c.y < rect.y + h && c.y + c.h > rect.y)
    // Never obscure the previous answer when a narrow viewport is full.
    if (covered) rect = place(peers, covered, w, h)
    frame(rect, covered ?? peers.at(-1))
    return rect
  }

  function openSource(path: string) {
    const existing = walk.items.find(c => c.path === path)
    if (existing) {
      walk.open(path)
      frame(existing, items.at(-1))
    } else {
      walk.openAt(path, nextFrame(true))
    }
  }

  function placeReply(message: PersonalChatMessage, dropped?: Rect) {
    const current = items.find(c => c.id === message.id)
    if (current) {
      if (!dropped) frame(current)
      raise(current, dropped ?? current)
      return
    }
    const reply = {...(dropped ?? nextFrame(false, message)), id: message.id, message, group: group.id}
    set(s => ({...s, cards: [...s.cards, reply]}))
  }

  // Only a marker travels through the browser's drag store. Text stays in React.
  function dragReply(message?: PersonalChatMessage) { drag.current = message }
  function onDrag(e: DragEvent) {
    const message = drag.current
    const plot = e.target instanceof Element && e.target.closest('.global-plot')
    if (!plot || !message || !e.dataTransfer.types.includes('application/x-wuwei-reply')) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'copy'
    if (e.type !== 'drop') return
    drag.current = undefined
    const camera = walk.camera.current?.cam
    if (!camera) return placeReply(message)
    const box = plot.getBoundingClientRect()
    const {w, h} = items.find(c => c.id === message.id) ?? size(false, message)
    const center = canvasPoint(camera, e.clientX - box.left - box.width / 2, e.clientY - box.top - box.height / 2)
    placeReply(message, {x: center.x - w / 2, y: center.y - h / 2, w, h})
  }

  const layer = !!items.length && <OpenNote value={openSource}>{items.map(reply => <ReplyCard key={reply.id} reply={reply}
    raise={rect => raise(reply, rect)} remove={() => remove(reply)} saved={path => {
      const {x, y, w, h} = reply
      walk.change(path, {x, y, w: Math.max(w, 276), h: Math.max(h, 224)})
      remove(reply)
    }} />)}</OpenNote>
  return {items, layer, placeReply, dragReply, onDrag, openSource, clear}
}

function ReplyCard({reply, raise, remove, saved}: {reply: Reply; raise: (rect?: Rect) => void; remove: () => void; saved: (path: string) => void}) {
  const desk = useDesk()
  const {message} = reply
  const ref = useRef<HTMLElement>(null)
  const frame = useCardDrag(ref, reply, {minW: 248, minH: 144, maxW: 1600, maxH: 1600}, raise)
  return <article ref={ref} className="walk-card personal-reply" aria-label={tr('临时回复')} style={frame.style}
    onPointerDownCapture={() => raise()} onFocusCapture={() => raise()}>
    <div className="card-handle" onPointerDown={e => frame.down(e)} {...frame.bind}>
      <h2 title={tr('刷新后移除，保存为笔记可长期保留')}>{tr('临时回复')}</h2>
      <button className="text-button" onClick={() => {
        const now = new Date()
        const stamp = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace('T', ' ').replaceAll(':', '')
        desk.saveAINote({title: tr('存为笔记'), suggestedPath: tr('助手回复 {0}.md', stamp),
          body: message.content, provider: tr('个人助手'), onSaved: saved})
      }}>{tr('存为笔记')}</button>
      <button className="icon-button close-card" aria-label={tr('关闭卡片')} title={tr('关闭卡片')} onClick={remove}><Icon name="close" /></button>
    </div>
    <div className="personal-reply-body" tabIndex={0}>
      {!workspaceResult(message) && <Markdown text={message.content} />}
      <PersonalActivity message={message} />
    </div>
    <CardResizeHandles frame={frame} />
  </article>
}

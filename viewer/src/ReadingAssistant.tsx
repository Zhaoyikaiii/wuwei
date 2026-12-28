import {useEffect, useRef, useState} from 'react'
import {createPortal} from 'react-dom'
import {AgentCard} from './AgentCard'
import {ConversationAvatar} from './AgentAvatar'
import type {AgentController} from './useAgentCards'
import type {Board} from './WalkLayer'
import {tr} from './i18n'
import {Icon} from './Icon'

const widthKey = 'wuwei.assistant.width'
const clampWidth = (width: number) => Math.max(320, Math.min(width, 760, window.innerWidth * .56))

export function AssistantTrigger({controller}: {controller: AgentController}) {
  const {bubbleId, collapseBubble, showBubble} = controller
  const title = tr('阅读助手')
  return <button className="icon-button reading-assistant-trigger" title={title} aria-label={title}
    aria-expanded={!!bubbleId} aria-controls={bubbleId ? 'reading-assistant' : undefined}
    data-running={controller.cards.some(c => c.conversation && c.turnId)}
    onClick={() => bubbleId ? collapseBubble() : showBubble()}><Icon name="reading" /></button>
}

export function ReadingAssistant({board, controller}: {board: Board; controller: AgentController}) {
  const {bubbleId, assistantMode, moveAssistant, collapseBubble, showBubble, newBubble} = controller
  const docked = assistantMode === 'right'
  const bubble = useRef<HTMLElement>(null)
  const [width, setWidth] = useState(() => clampWidth(Number(localStorage.getItem(widthKey)) || 408))
  const conversations = controller.cards.filter(c => c.conversation)
  const current = conversations.find(c => c.id === bubbleId)
  useEffect(() => {
    if (docked) return
    const outside = (e: PointerEvent) => {
      if (!(e.target instanceof Element) || bubble.current?.contains(e.target)) return
      if (!e.target.closest('dialog,[popover],.reading-assistant-trigger')) collapseBubble()
    }
    const blur = () => {
      if (document.activeElement instanceof HTMLIFrameElement) collapseBubble()
    }
    window.addEventListener('pointerdown', outside, true)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('pointerdown', outside, true)
      window.removeEventListener('blur', blur)
    }
  }, [docked, collapseBubble])
  if (!current) return null

  function resize(value: number) {
    const next = clampWidth(value)
    setWidth(next)
    localStorage.setItem(widthKey, String(next))
  }
  const switchLabel = docked ? tr('居中打开对话') : tr('停靠右侧')
  const content = (
    <section ref={bubble} className="reading-assistant" id="reading-assistant" role={docked ? 'complementary' : 'dialog'}
      aria-label={tr('阅读助手')} data-mode={assistantMode} style={docked ? {width} : undefined}
      data-chat={!!current.messages.length} onPointerDown={e => e.stopPropagation()} onWheel={e => e.stopPropagation()}
      onKeyDown={e => {
        e.stopPropagation()
        if (e.key !== 'Escape' || e.nativeEvent.isComposing || e.defaultPrevented || e.currentTarget.querySelector(':popover-open')) return
        e.preventDefault()
        collapseBubble()
        document.querySelector<HTMLButtonElement>('.reading-assistant-trigger')?.focus({preventScroll: true})
      }}>
      {docked && <div className="assistant-resize" role="separator" aria-label={tr('调整对话栏宽度')} tabIndex={0}
        aria-orientation="vertical" aria-valuenow={width} aria-valuemin={320} aria-valuemax={760}
        onPointerDown={e => { if (e.button === 0) { e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId) } }}
        onPointerMove={e => {
          if (e.currentTarget.hasPointerCapture(e.pointerId)) resize(bubble.current!.getBoundingClientRect().right - e.clientX)
        }}
        onDoubleClick={() => resize(408)}
        onKeyDown={e => {
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault()
            resize(width + (e.key === 'ArrowLeft' ? 20 : -20))
          }
        }} />}
      <header>
        <ConversationAvatar card={current} />
        <strong>{tr('阅读助手')}</strong>
        {conversations.length > 1 && <select aria-label={tr('切换对话')} value={current.id} onChange={e => showBubble(e.currentTarget.value)}>
          {conversations.map((c, index) => <option key={c.id} value={c.id}>
            {index + 1} · {[c.sourcePath?.split('/').at(-1), c.messages[0]?.text || c.draft || c.initialPrompt || tr('新对话')].filter(Boolean).join(' · ').slice(0, 64)}
          </option>)}
        </select>}
        <span />
        <button className="icon-button" aria-label={tr('新对话')} title={tr('新对话')} onClick={newBubble}><Icon name="plus" /></button>
        <button className="icon-button" aria-label={tr('停靠左侧')} title={tr('停靠左侧')} onClick={() => moveAssistant(current.id, 'left')}><Icon name="panelLeft" /></button>
        <button className="icon-button" aria-label={switchLabel} title={switchLabel} onClick={() => moveAssistant(current.id, docked ? 'center' : 'right')}><Icon name={docked ? 'message' : 'panelRight'} /></button>
        <button className="icon-button" aria-label={tr('收起对话')} title={tr('收起对话') + ' (Esc)'} onClick={collapseBubble}><Icon name={docked ? 'right' : 'down'} /></button>
      </header>
      <AgentCard key={current.tabId} card={current} active vaultRoot={board.walk.root}
        liveTerm={controller.herdr?.terminals?.find(t => t.address === current.terminal)}
        controller={controller} cards={board.cards} activeNote={board.walk.active} openNotes={board.walk.visible.map(c => c.path)}
        openNote={path => { if (!docked) collapseBubble(); board.walk.open(path) }} />
    </section>
  )
  return docked ? content : createPortal(content, document.body)
}

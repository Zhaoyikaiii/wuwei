import {tr} from './i18n.ts'
import {useEffect, useRef, useState} from 'react'
import {AgentCard} from './AgentCard'
import {ConversationAvatar} from './AgentAvatar'
import {Icon} from './Icon'
import type {Board} from './WalkLayer'
import {useExternalTerminals, type AgentCardState, type AgentController} from './useAgentCards'
import {terminalHeading} from './agentLabels'
import {TerminalMenu, type MenuPoint} from './TerminalMenu'
import type {HerdrTerminal} from './api'

function TerminalHeading({controller, card, live}: {controller: AgentController; card: AgentCardState; live?: HerdrTerminal}) {
  const [menu, setMenu] = useState<MenuPoint | null>(null)
  const {name, state, label} = terminalHeading(card, live)
  const terminal = card.terminal!
  const title = [...new Set([name, terminal, live?.cwd, card.error].filter(Boolean))].join(' · ')
  const hasMenu = !terminal.includes('/') && controller.herdr?.app_available !== false
  return (
    <div className="terminal-heading" data-state={state}>
      {hasMenu ? (
        <button type="button" title={title} aria-haspopup="menu" aria-expanded={!!menu}
          onClick={e => {
            const {left, bottom} = e.currentTarget.getBoundingClientRect()
            setMenu({x: left, y: bottom + 4})
          }}>
          <strong>{name}</strong><Icon name="down" />
        </button>
      ) : <strong title={title}>{name}</strong>}
      <span role="status">{label}</span>
      {hasMenu && menu && <TerminalMenu point={menu} dismiss={setMenu} actions={[
        {label: tr('预览'), hint: tr('在 Herdr 中悬停预览该终端 (Peek)'), run: () => void controller.focusHerdr(card.id, terminal, 'peek')},
        {label: tr('在 Herdr 中打开'), run: () => void controller.focusHerdr(card.id, terminal, 'focus')},
      ]} />}
    </div>
  )
}

export function AgentPanel({board, controller}: {board: Board; controller: AgentController}) {
  const {cards, activeId, panelOpen, openHub, hide} = controller
  const panel = useRef<HTMLElement>(null)
  const current = cards.find(c => c.id === activeId)
  const address = panelOpen ? current?.terminal : undefined
  const bound = address ? controller.herdr?.terminals?.find(t => t.address === address) : undefined
  const external = useExternalTerminals(controller, !!address && !bound)
  const live = bound ?? (address ? external.data?.find(t => t.address === address) : undefined)
  const [expanded, setExpanded] = useState(false)
  useEffect(() => {
    if (!panelOpen) setExpanded(false)
  }, [panelOpen])
  if (!cards.length) return null

  function openNote(path: string) {
    if (expanded) setExpanded(false)
    if (panel.current && panel.current.offsetWidth >= window.innerWidth - 16) hide()
    board.walk.open(path)
  }
  function backToList() {
    hide()
    openHub()
  }
  return (
    <aside className="agent-panel" id="agent-panel" aria-label={tr('AI 助手与终端面板')} ref={panel} hidden={!panelOpen}
      data-expanded={expanded} onKeyDown={(e) => {
        if (e.target instanceof Element && e.target.closest('dialog')) { e.stopPropagation(); return }
        if (e.key === 'Escape' && !e.nativeEvent.isComposing && !e.defaultPrevented) {
          e.preventDefault()
          if (expanded) setExpanded(false)
          else backToList()
        }
      }}>
      <header className="agent-panel-header">
        <button type="button" className="terminal-back" onClick={backToList} aria-label={tr('返回终端列表')} title={tr('返回终端列表')}>
          <Icon name="left" />{address ? tr('返回') : tr('返回终端列表')}
        </button>
        {panelOpen && current?.conversation && <ConversationAvatar card={current} />}
        {address && current && <TerminalHeading key={current.id} controller={controller} card={current} live={live} />}
        {current?.conversation && <button className="icon-button" title={tr('居中打开对话')} aria-label={tr('居中打开对话')}
          onClick={() => controller.moveAssistant(current.id, 'center')}><Icon name="message" /></button>}
        {current?.conversation && <button className="icon-button" title={tr('停靠右侧')} aria-label={tr('停靠右侧')}
          onClick={() => controller.moveAssistant(current.id, 'right')}><Icon name="panelRight" /></button>}
        <button className="icon-button panel-expand" title={expanded ? tr('恢复侧栏') : tr('展开面板')} aria-label={expanded ? tr('恢复侧栏') : tr('展开面板')} onClick={() => setExpanded(!expanded)}><Icon name={expanded ? 'shrink' : 'expand'} /></button>
        <button className="icon-button" title={tr('收起终端面板')} aria-label={tr('收起终端面板')} onClick={hide}><Icon name="menu" /></button>
      </header>
      {cards.filter(c => c.id !== controller.bubbleId).map((card) => <AgentCard key={card.tabId} card={card} liveTerm={card.id === activeId ? live : undefined} active={panelOpen && card.id === activeId} vaultRoot={board.walk.root}
        controller={controller} cards={board.cards} activeNote={board.walk.active} openNotes={board.walk.visible.map((c) => c.path)}
        openNote={openNote} />)}
    </aside>
  )
}

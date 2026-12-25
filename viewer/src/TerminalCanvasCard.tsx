import {resumeAgent} from './workspaceTerminal'
import {tr} from './i18n.ts'
import {useMemo, useRef, useState, type MouseEvent} from 'react'
import {TerminalMenu, type MenuPoint} from './TerminalMenu'
import {HerdrScreen} from './HerdrScreen'
import {machineAccent} from './HerdrHub'
import {Icon} from './Icon'
import type {HerdrTerminal} from './api'
import {useDesk} from './desk'
import {noteLimits, type Rect} from './boardGeometry'
import {CardResizeHandles, findGroupTabAt, findNoteCardAt, useCardDrag} from './WalkLayer'
import type {CanvasTerminalCard} from './useCanvasTerminals'
import {groupLabel} from './groupState'
import type {Group} from './useWalk'

export function RebuildTerminal({card, reconnect}: {card: CanvasTerminalCard; reconnect: (mode?: 'new' | 'resume') => void}) {
  const program = resumeAgent(card.program)
  const label = program === 'codex' ? 'Codex' : program === 'claude' ? 'Claude' : 'Shell'
  const target = (card.machine || tr('本机')) + ' · ' + card.cwd
  return <>
    {program && <button type="button" className="plain-button" onClick={() => reconnect('resume')}
      title={tr('在原目录选择历史会话') + ' · ' + target}>{tr('恢复 {0} 会话', label)}</button>}
    <button type="button" className="plain-button" onClick={() => reconnect('new')}
      title={tr('在 {0} 新建会话，保留目录，不重放历史命令', card.machine || tr('本机')) + ' · ' + card.cwd}>
      {tr('重建 {0}', label)}
    </button>
  </>
}

export function TerminalCanvasCard({card, liveTerm, active, overview, otherGroups = [], tabHosts = [], onMove, onMoveToGroup, onAttachToTabGroup, onActivate, onToggleFullscreen, onMinimize, onRemove, onOpenPanel, onMoveToPanel, onOpenHerdr, onReconnect}: {
  card: CanvasTerminalCard
  liveTerm?: HerdrTerminal
  active: boolean
  overview: boolean
  otherGroups?: Group[]
  tabHosts?: {tabGroup: string; title: string}[]
  onMove: (rect: Rect, lockedSize?: boolean) => void
  onMoveToGroup?: (targetGroupId: string) => void
  onAttachToTabGroup?: (tabGroup: string) => void
  onActivate: () => void
  onToggleFullscreen: () => void
  onMinimize: () => void
  onRemove: () => void
  onOpenPanel: () => void
  onMoveToPanel: () => void
  onOpenHerdr?: () => void
  onReconnect: (mode?: 'new' | 'resume') => void
}) {
  const desk = useDesk()
  const cardRef = useRef<HTMLElement>(null)
  const [menu, setMenu] = useState<MenuPoint | null>(null)
  const drop = useMemo(() => (onMoveToGroup || onAttachToTabGroup ? {
    find: (x: number, y: number) => {
      if (onMoveToGroup) {
        const tab = findGroupTabAt(x, y)
        if (tab) return {el: tab, attr: 'data-drop-target'}
      }
      if (onAttachToTabGroup) {
        const noteCard = findNoteCardAt(x, y, cardRef.current)
        if (noteCard && noteCard.dataset.tabGroup) return {el: noteCard, attr: 'data-tab-drop-target'}
      }
      return null
    },
    commit: (el: HTMLElement) => {
      if (el.dataset.groupId && onMoveToGroup) {
        onMoveToGroup(el.dataset.groupId)
        return
      }
      if (el.dataset.tabGroup && onAttachToTabGroup) {
        onAttachToTabGroup(el.dataset.tabGroup)
      }
    },
  } : undefined), [onMoveToGroup, onAttachToTabGroup])
  const frame = useCardDrag(cardRef, card, noteLimits(card.w, card.h), onMove, undefined, drop)
  const lockLabel = card.lockedSize && tr('已锁定平铺尺寸（{0}×{1}），点击取消锁定', card.w, card.h)
  const color = machineAccent(card.machine, !card.machine)
  const status = liveTerm?.status || (card.status === 'ready' ? 'idle' : card.status)
  const title = liveTerm?.title || liveTerm?.name || card.title || card.terminal
  const cwd = liveTerm?.cwd || card.cwd

  const openContextMenu = (e: MouseEvent) => {
    if (e.shiftKey) return
    e.preventDefault()
    e.stopPropagation()
    if (!active) onActivate()
    setMenu({x: e.clientX, y: e.clientY})
  }

  return (
    <article ref={cardRef} className="walk-card terminal-card" data-terminal-id={card.id} aria-label={tr('终端 {0}', card.terminal)}
      data-active={active} data-expanded={!!card.originalRect} data-overview={overview} hidden={!!card.minimized} style={frame.style}
      onContextMenu={openContextMenu}
      onPointerDownCapture={() => { if (!active) onActivate() }}
      onFocusCapture={() => { if (!active) onActivate() }}>
      <div className="card-handle terminal-handle" onPointerDown={(e) => frame.down(e)} {...frame.bind}
        onDoubleClick={(e) => { if (!(e.target as Element).closest('button')) onToggleFullscreen() }}>
        <span className="herdr-machine-tag" style={{'--machine-color': color} as React.CSSProperties}>
          {card.machine || tr('本机')}
        </span>
        <i className="herdr-status-dot" data-status={status} title={status} />
        <h2 title={[title, card.terminal, cwd].filter(Boolean).join(' · ')}>{title}</h2>
        <code className="herdr-addr">{card.terminal}</code>
        {lockLabel && <button className="icon-button card-size-lock" aria-pressed="true" aria-label={lockLabel} title={lockLabel}
          onClick={() => onMove(card, false)}><Icon name="lock" /></button>}
        <button type="button" className="icon-button" title={tr('隐藏终端（收到 Dock，保持后台连接）')} aria-label={tr('隐藏终端')} onClick={onMinimize}>
          <Icon name="minus" />
        </button>
        <button type="button" className="icon-button"
          title={card.originalRect ? tr('还原大小') + ' (Ctrl+Enter)' : tr('全屏展示') + ' (Ctrl+Enter)'}
          aria-label={card.originalRect ? tr('还原大小') : tr('全屏展示')}
          onClick={onToggleFullscreen}>
          <Icon name={card.originalRect ? 'shrink' : 'expand'} />
        </button>
        <button type="button" className="icon-button" title={tr('移到左侧栏打开（关闭画布卡片）')} aria-label={tr('移到左侧栏打开')} onClick={onMoveToPanel}>
          <Icon name="menu" />
        </button>
        <button type="button" className="icon-button close-card" title={tr('移出画布（保留后台终端）')} aria-label={tr('移出画布')} onClick={onRemove}>
          <Icon name="close" />
        </button>
      </div>

      {overview ? (
        <div className="terminal-overview" onClick={onActivate}>
          <span className="herdr-machine-tag" style={{'--machine-color': color} as React.CSSProperties}>
            {card.machine || tr('本机')}
          </span>
          <strong>{title}</strong>
          <code>{card.terminal}</code>
          {cwd && <p>{cwd}</p>}
        </div>
      ) : card.status === 'ready' && card.generation ? (
        <HerdrScreen key={card.generation} id={card.id} generation={card.generation} live={liveTerm}
          reconnect={() => onReconnect()} rebuild={<RebuildTerminal card={card} reconnect={onReconnect} />} autoFocus={active}
          save={(body) => desk.saveAINote({body, provider: `${card.machine || tr('本机')} · ${title}`})} />
      ) : (
        <div className="terminal-placeholder">
          <span>{card.status === 'connecting' ? tr('正在连接 Herdr 终端…') : card.error || tr('终端已断开')}</span>
          {card.status !== 'connecting' && <RebuildTerminal card={card} reconnect={onReconnect} />}
          {card.status !== 'connecting' && (
            <button type="button" className="plain-button" onClick={() => onReconnect()}>
              <Icon name="refresh" />{tr('重新连接')}
            </button>
          )}
        </div>
      )}

      <CardResizeHandles frame={frame} />

      {menu && <TerminalMenu point={menu} dismiss={setMenu} actions={[
        {label: tr('移到左侧栏打开'), icon: 'menu', run: onMoveToPanel},
        {label: tr('在左侧栏同时打开'), icon: 'expand', run: onOpenPanel},
        ...(onOpenHerdr ? [{label: tr('在 Herdr 中打开'), icon: 'outgoing', run: onOpenHerdr}] : []),
        ...(onAttachToTabGroup && tabHosts.length > 0 ? tabHosts.map((h, i) => ({
          label: tr('加入标签区「{0}」', h.title),
          icon: 'tabs' as const,
          divider: i === 0,
          run: () => onAttachToTabGroup(h.tabGroup),
        })) : []),
        ...(onMoveToGroup && otherGroups.length > 0 ? otherGroups.map((g, i) => ({
          label: tr('移至工作组「{0}」', groupLabel(g)),
          icon: 'groups' as const,
          divider: i === 0,
          run: () => onMoveToGroup(g.id),
        })) : []),
        {label: tr('隐藏终端（收到 Dock）'), icon: 'minus', divider: true, run: onMinimize},
        {label: tr('移出画布'), icon: 'close', danger: true, run: onRemove},
      ]} />}
    </article>
  )
}

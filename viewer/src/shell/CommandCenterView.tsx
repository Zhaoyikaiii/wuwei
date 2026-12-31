import {useLayoutEffect, useRef, useState, type ReactNode} from 'react'
import {tr} from '../i18n'
import {Icon} from '../Icon'
import {TextField} from '../ui'
import {isLiveTerminal, terminalName} from '../agentLabels'
import {OpenSession} from '../PersonalCards'
import type {useHerdrInbox} from '../Inbox'
import {inboxKey, type InboxRow} from '../inboxModel'
import {sessionOffline, useBotMachine} from '../machineBot'
import {useDismissedSessions} from './dismissedSessions'
import {Glyph, hostLabel, MachineWorkspace} from './MachineBar'
import {SidebarSlot, useSidebarHost} from './SidebarSlot'
import {sessionBadge} from './agentFeed'

type Props = {
  assistant: (tools: ReactNode) => ReactNode
  close?: () => void
  opsOpen: boolean
  onToggleOps: () => void
  inbox: ReturnType<typeof useHerdrInbox>
  onOpenSession: (row: InboxRow) => void
  onOpenAgents: () => void
}

export function CommandCenterView({assistant, close, opsOpen, onToggleOps, inbox, onOpenSession, onOpenAgents}: Props) {
  const {host, hosts, select} = useBotMachine()
  const dismissed = useDismissedSessions()
  const layout = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const dismiss = useRef<HTMLButtonElement>(null)
  const [narrow, setNarrow] = useState(false)
  const [search, setSearch] = useState('')
  const [overlay, setOverlay] = useState(false)
  useLayoutEffect(() => {
    const region = layout.current!
    function measure() {
      const width = region.clientWidth
      setNarrow(width > 0 && width <= 760)
      if (width > 760) setOverlay(false)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(region)
    return () => observer.disconnect()
  }, [])
  const open = !close && (narrow ? overlay : opsOpen)
  const sidebarHost = useSidebarHost()
  const docked = !close && !narrow && opsOpen && !!sidebarHost
  useLayoutEffect(() => {
    if (overlay) dismiss.current?.focus({preventScroll: true})
  }, [overlay])
  function toggle() {
    if (narrow) setOverlay(!overlay)
    else onToggleOps()
    if (open) requestAnimationFrame(() => trigger.current?.focus({preventScroll: true}))
  }
  const liveAll = inbox.rows.filter(r => isLiveTerminal(r.terminal) && !dismissed.has(inboxKey(r.terminal)))
  const countByHost = new Map<string, number>()
  for (const r of liveAll) {
    const id = r.terminal.machine || 'local'
    countByHost.set(id, (countByHost.get(id) ?? 0) + 1)
  }
  const onlineHosts = hosts.filter(h => h.online).length
  const rows = liveAll.filter(r => (r.terminal.machine || 'local') === host.id)
  const matches = rows.filter(row => terminalName(row.terminal).toLowerCase().includes(search.trim().toLowerCase()))
  return <MachineWorkspace label="Personal Bot">
    <div ref={layout} className="bot-layout" onKeyDown={e => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing || !overlay) return
      e.preventDefault()
      e.stopPropagation()
      toggle()
    }}>
      {open && <SidebarSlot active={docked}>
        <aside className="bot-rail context-pane" data-docked={docked} aria-label={tr('机器和会话')}>
          <header>
            <h2>{docked ? tr('机器节点') : tr('机器')}</h2>
            {docked
              ? <span className="ui-meta bot-host-ratio">{onlineHosts} / {hosts.length}</span>
              : <button ref={dismiss} type="button" onClick={toggle} aria-label={tr('关闭')}><Glyph name="close"/></button>}
          </header>
          {hosts.map(h => {
            const sessionsOnHost = countByHost.get(h.id) ?? 0
            return <button className="bot-item bot-host" key={h.id} type="button" aria-pressed={host.id === h.id} onClick={() => {select(h.id); setSearch(''); if (overlay) toggle()}}>
              <span className="bot-host-copy">
                <code title={hostLabel(h)}>{hostLabel(h)}</code>
                {sessionsOnHost > 0 && <small className="bot-host-sub ui-meta">{tr('{0} 个活跃会话', sessionsOnHost)}</small>}
              </span>
              {!h.online && <small>{tr('离线')}</small>}
            </button>
          })}
          <header><h2>{docked ? tr('当前机器会话') : tr('会话')}</h2><span className="ui-meta">{rows.length}</span><button type="button" onClick={onOpenAgents}>{tr('全部会话')}</button></header>
          {rows.length > 0 && <TextField type="search" value={search} onEdit={setSearch} placeholder={tr('搜索会话')}
            leading={<Icon name="search"/>} clearLabel={tr('清除筛选')}/>}
          {!matches.length && <p role="status">{inbox.query.isError ? tr('无法读取 Herdr 终端') :
            inbox.query.isPending ? tr('正在读取终端…') : rows.length ? tr('没有匹配的会话') : tr('Herdr 暂无终端')}</p>}
          {matches.map(row => {
            const t = row.terminal
            const status = sessionBadge(row)
            const offline = sessionOffline(row, hosts)
            const attention = !offline && row.filter === 'attention'
            return <button className="bot-item" key={inboxKey(t)} type="button" onClick={() => onOpenSession(row)}>
              <span className="bot-session-label">
                {status.live && !offline && !inbox.query.isError && <i className="agent-running" role="img" aria-label={status.label}/>}
                {attention && !status.live && <i className="bot-attention-dot" aria-hidden="true"/>}
                <span>{terminalName(t)}</span>
              </span>
              {offline ? <small>{tr('离线')}</small>
                : attention ? <small className="bot-item-alert">{status.label}</small>
                : t.agent ? <small className="ui-meta">{t.agent}</small> : null}
            </button>
          })}
        </aside>
      </SidebarSlot>}
      <div className="bot-stream" inert={narrow && open}>
        <OpenSession value={agent => {
          const row = inbox.rows.find(r => r.terminal.address === agent.id && (!agent.created_ms || r.created_ms === agent.created_ms))
          if (row) onOpenSession(row)
          else onOpenAgents()
        }}>{assistant(close
          ? <button type="button" className="icon-button" aria-label={tr('关闭')} onClick={close}><Glyph name="close"/></button>
          : <button ref={trigger} type="button" className={docked ? 'icon-button collapse' : 'icon-button'} aria-label={tr('机器和会话')} title={tr('机器和会话')}
            aria-expanded={open} onClick={toggle}><Glyph name="list"/></button>
        )}</OpenSession>
      </div>
    </div>
  </MachineWorkspace>
}

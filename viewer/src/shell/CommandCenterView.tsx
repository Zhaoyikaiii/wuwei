import {useLayoutEffect, useRef, useState, type ReactNode} from 'react'
import {tr} from '../i18n'
import {isLiveTerminal, terminalName} from '../agentLabels'
import {OpenSession} from '../PersonalCards'
import type {useHerdrInbox} from '../Inbox'
import {inboxKey, type InboxRow} from '../inboxModel'
import {sessionOffline, useBotMachine} from '../machineBot'
import {useDismissedSessions} from './dismissedSessions'
import {Glyph, hostLabel, MachineWorkspace} from './MachineBar'
import {sessionBadge} from './SessionInspector'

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
  const [narrow, setNarrow] = useState(false)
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
  const toggle = narrow ? () => setOverlay(!overlay) : onToggleOps
  const rows = inbox.rows.filter(r => (r.terminal.machine || 'local') === host.id && isLiveTerminal(r.terminal) && !dismissed.has(inboxKey(r.terminal)))
  return <MachineWorkspace label="Personal Bot">
    <style>{styles}</style>
    <div ref={layout} className="bot-layout" onKeyDown={e => {if (e.key === 'Escape' && !e.defaultPrevented && open) toggle()}}>
      <div className="bot-stream">
        <OpenSession value={agent => {
          const row = inbox.rows.find(r => r.terminal.address === agent.id && (!agent.created_ms || r.created_ms === agent.created_ms))
          if (row) onOpenSession(row)
          else onOpenAgents()
        }}>{assistant(close
          ? <button type="button" className="icon-button" aria-label={tr('关闭')} onClick={close}><Glyph name="close"/></button>
          : <button type="button" className="icon-button" aria-label={tr('机器和会话')} title={tr('机器和会话')}
            aria-expanded={open} onClick={toggle}><Glyph name="board"/></button>
        )}</OpenSession>
      </div>
      {open && <aside className="bot-rail">
        <header>{tr('机器')}<button type="button" onClick={toggle} aria-label={tr('关闭')}><Glyph name="close"/></button></header>
        {hosts.map(h => <button className="bot-item" key={h.id} type="button" aria-pressed={host.id === h.id} onClick={() => {select(h.id); setOverlay(false)}}>
          <code title={hostLabel(h)}>{hostLabel(h)}</code>{!h.online && <small>{tr('离线')}</small>}
        </button>)}
        <header>{tr('会话')}<button type="button" onClick={onOpenAgents}>{tr('收件箱')}</button></header>
        {rows.map(row => {
          const t = row.terminal
          const status = sessionBadge(row)
          const offline = sessionOffline(row, hosts)
          return <button className="bot-item" key={inboxKey(t)} type="button" onClick={() => onOpenSession(row)}>
            <span>{status.live && !offline && !inbox.query.isError && <i className="agent-running" role="img" aria-label={status.label}/>}{terminalName(t)}</span>
            {(offline || row.filter === 'attention') && <small>{offline ? tr('离线') : status.label}</small>}
          </button>
        })}
      </aside>}
    </div>
  </MachineWorkspace>
}

const styles = `
.bot-layout,.bot-stream{position:relative;display:flex;flex:1;min-width:0;min-height:0}
.bot-rail{flex:0 0 232px;padding:0 var(--aui-inset) var(--aui-inset);overflow:auto;background:var(--aui-inspector);border-inline-start:1px solid var(--aui-shell-edge)}
.bot-rail header{display:flex;align-items:center;gap:8px;color:var(--aui-muted);font-size:12px;justify-content:space-between;padding-left:10px}
.bot-rail header:first-child{min-height:var(--aui-header)}
.bot-rail header:not(:first-child){margin-top:var(--aui-section-gap)}
.bot-rail .bot-item{min-height:38px;height:auto;gap:10px;justify-content:flex-start;width:100%;margin-top:6px;color:var(--aui-nav);padding:6px 10px;border-radius:var(--aui-radius-sm)}
.bot-rail .bot-item[aria-pressed=true]{font-weight:500;color:var(--aui-selected-ink);background:var(--aui-selected)}
.bot-item>span{white-space:normal;text-align:left;min-width:0;overflow-wrap:anywhere}
.bot-item>code{font:12px var(--aui-font-mono);font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bot-item small{font-size:12px;color:var(--aui-muted);margin-left:auto}
.bot-intro{display:grid;gap:8px;margin:auto auto 24px;color:var(--aui-muted)}
.bot-intro strong,.bot-intro>span{font:12px var(--aui-font-mono);font-variant-numeric:tabular-nums;overflow-wrap:anywhere}
.bot-intro strong{font-weight:500;color:var(--aui-ink)}
.bot-intro span:empty{display:none}
.bot-intro>div{display:flex;gap:8px;flex-wrap:wrap;margin-left:-10px}
.bot-intro button:enabled:hover{color:var(--aui-ink)}
.personal-chat[data-empty=true] .personal-entry{margin-top:0;margin-bottom:auto}
@container(max-width:760px){.bot-rail{position:absolute;right:0;inset-block:0;z-index:4;width:min(250px,100%);box-shadow:var(--aui-shadow-popover)}}
`

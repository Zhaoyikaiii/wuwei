import {useLayoutEffect, useRef, useState, type ReactNode} from 'react'
import {tr} from '../i18n'
import {isLiveTerminal, terminalName} from '../agentLabels'
import {OpenSession} from '../PersonalCards'
import type {useHerdrInbox} from '../Inbox'
import {inboxKey, type InboxRow} from '../inboxModel'
import {useBotMachine} from '../machineBot'
import {useDismissedSessions} from './dismissedSessions'
import {Glyph, hostLabel, MachineBar, MachineWorkspace} from './MachineBar'
import {sessionBadge} from './SessionInspector'

type Props = {
  assistant: ReactNode
  close?: () => void
  opsOpen: boolean
  onToggleOps: () => void
  inbox: ReturnType<typeof useHerdrInbox>
  onOpenSession: (row: InboxRow) => void
  onOpenAgents: () => void
  onNew: (kind: 'agent' | 'terminal') => void
}

export function CommandCenterView({assistant, close, opsOpen, onToggleOps, inbox, onOpenSession, onOpenAgents, onNew}: Props) {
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
    <MachineBar title="Personal Bot">
      <button type="button" aria-label={tr('新建终端')} title={tr('新建终端')} disabled={!host.online} onClick={() => onNew('terminal')}>
        <span>{tr('终端')}</span>
      </button>
      <button type="button" className="mw-primary" aria-label={tr('新建 Agent')} title={tr('新建 Agent')} disabled={!host.online} onClick={() => onNew('agent')}>
        <span>Agent</span>
      </button>
      {close ? <button type="button" aria-label={tr('关闭')} onClick={close}><Glyph name="close"/></button> :
      <button type="button" aria-label={tr('机器和会话')} title={tr('机器和会话')} aria-expanded={open} onClick={toggle}><Glyph name="board"/></button>}
    </MachineBar>
    <div ref={layout} className="bot-layout" onKeyDown={e => {if (e.key === 'Escape' && !e.defaultPrevented && open) toggle()}}>
      <div className="bot-stream">
        <OpenSession value={agent => {
          const row = inbox.rows.find(r => r.terminal.address === agent.id && (!agent.created_ms || r.created_ms === agent.created_ms))
          if (row) onOpenSession(row)
          else onOpenAgents()
        }}>{assistant}</OpenSession>
      </div>
      {open && <aside className="bot-rail">
        <header>{tr('机器')}<button type="button" onClick={toggle} aria-label={tr('关闭')}><Glyph name="close"/></button></header>
        {hosts.map(h => <button className="bot-item" key={h.id} type="button" aria-pressed={host.id === h.id} onClick={() => {select(h.id); setOverlay(false)}}>
          <span>{hostLabel(h)}</span>{!h.online && <small>{tr('离线')}</small>}
        </button>)}
        <header>{tr('会话')}<button type="button" onClick={onOpenAgents}>{tr('收件箱')}</button></header>
        {rows.map(row => {
          const t = row.terminal
          const status = sessionBadge(row)
          return <button className="bot-item" key={inboxKey(t)} type="button" onClick={() => onOpenSession(row)}>
            <span>{terminalName(t)}</span>
            {(!host.online || row.filter === 'attention') && <small>{host.online ? status.label : tr('离线')}</small>}
          </button>
        })}
      </aside>}
    </div>
  </MachineWorkspace>
}

const styles = `
.bot-layout,.bot-stream{position:relative;display:flex;flex:1;min-width:0;min-height:0}
.bot-rail{flex:0 0 232px;padding:var(--aui-inset);overflow:auto;background:var(--aui-surface)}
.bot-rail header,.bot-tools{display:flex;align-items:center;gap:8px;color:var(--aui-muted);font-size:12px}
.bot-rail header{justify-content:space-between;padding-left:10px}
.bot-rail header:not(:first-child){margin-top:var(--aui-section-gap)}
.bot-item{height:38px;gap:10px;justify-content:flex-start;width:100%;margin-top:6px;color:var(--aui-text)}
.bot-item[aria-pressed=true]{font-weight:500;color:var(--aui-ink)}
.bot-item>span{white-space:nowrap;text-align:left;min-width:0;text-overflow:ellipsis;overflow:hidden}
.bot-item small{font-size:12px;color:var(--aui-muted);margin-left:auto}
.bot-tools{flex:none;flex-wrap:wrap;justify-content:flex-end;padding:0 var(--aui-inset)}
.bot-tools>span{margin-right:auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bot-tools .personal-brief{width:auto;height:32px;margin:0}
.bot-tools .personal-brief strong{color:inherit;font:inherit}
.bot-tools .personal-brief :is(.icon,span){display:none}
.bot-tools button[aria-expanded=true]{color:var(--aui-ink)}
.bot-tools button{padding:0 6px}
.bot-intro{display:grid;gap:8px;width:min(100% - 56px,824px);margin:auto auto 24px;color:var(--aui-muted)}
.bot-intro strong{font-size:20px;font-weight:500;color:var(--aui-ink);overflow-wrap:anywhere}
.bot-intro span:empty{display:none}
.bot-intro>div{display:flex;gap:8px;flex-wrap:wrap;margin-left:-10px}
.bot-intro button:enabled:hover{color:var(--aui-ink)}
.personal-chat[data-empty=true] .personal-entry{margin-top:0;margin-bottom:auto}
@container(max-width:760px){.bot-rail{position:absolute;right:0;inset-block:0;z-index:4;width:min(250px,100%);box-shadow:var(--aui-shadow-popover)}}
@container(max-width:440px){.bot-tools{padding:0 8px;gap:2px}.bot-tools>span:empty{display:none}}
`

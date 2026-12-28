import {useLayoutEffect, useRef, useState, type ReactNode} from 'react'
import {tr} from '../i18n'
import {isLiveTerminal} from '../agentLabels'
import {OpenSession} from '../PersonalCards'
import type {useHerdrInbox} from '../Inbox'
import {inboxKey, type InboxRow} from '../inboxModel'
import {useBotMachine} from '../machineBot'
import {useDismissedSessions} from './dismissedSessions'
import {BotAvatar, Glyph, hostLabel, MachineBar, MachineWorkspace} from './MachineBar'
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
  const metrics = host.online && host.device?.metrics
  return <MachineWorkspace label="Personal Bot">
    <style>{styles}</style>
    <MachineBar title="Personal Bot">
      <button type="button" aria-label={tr('新建终端')} title={tr('新建终端')} disabled={!host.online} onClick={() => onNew('terminal')}>
        <Glyph name="terminal"/><span>{tr('终端')}</span>
      </button>
      <button type="button" className="mw-primary" aria-label={tr('新建 Agent')} title={tr('新建 Agent')} disabled={!host.online} onClick={() => onNew('agent')}>
        <Glyph name="plus"/><span>Agent</span>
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
          <BotAvatar host={h}/><span>{hostLabel(h)}</span><small>{h.online ? tr('在线') : tr('离线')}</small>
        </button>)}
        {metrics && <div className="bot-metrics">
          <span>CPU {Math.round(metrics.cpu)}%</span>
          {metrics.memory_total > 0 && <span>{tr('内存')} {Math.round(metrics.memory_used / metrics.memory_total * 100)}%</span>}
        </div>}
        <header>{tr('会话')}{host.online && (' · ' + rows.length)}<button type="button" onClick={onOpenAgents}>{tr('收件箱')}</button></header>
        {rows.map(row => {
          const t = row.terminal
          const status = sessionBadge(row)
          return <button className="bot-item" key={inboxKey(t)} type="button" onClick={() => onOpenSession(row)}>
            <i className="mw-dot" data-tone={host.online ? status.tone : 'neutral'}/>
            <span title={t.title || t.address}>{t.title || t.name || t.address}</span><small>{host.online ? status.label : tr('离线')}</small>
          </button>
        })}
      </aside>}
    </div>
  </MachineWorkspace>
}

const styles = `
.bot-layout,.bot-stream{position:relative;display:flex;flex:1;min-width:0;min-height:0}
.bot-rail{flex:0 0 236px;padding:8px;border-left:1px solid var(--ui-line);overflow:auto;background:var(--aui-surface)}
.bot-rail header,.bot-tools,.bot-metrics{height:34px;display:flex;align-items:center;justify-content:space-between;color:var(--ui-dim);padding:0 8px}
.bot-rail header:not(:first-child){margin-top:16px}
.bot-rail header button{padding:0 5px}
.bot-item{height:36px;gap:9px;justify-content:flex-start;width:100%;padding:0 8px}
.bot-item[aria-pressed=true]{background:var(--ui-soft)}
.bot-item>span:nth-child(2){text-align:left;min-width:0;text-overflow:ellipsis;overflow:hidden}
.bot-item small{font-size:11.5px;color:var(--ui-dim);margin-left:auto}
.bot-metrics{font:11.5px var(--mono);font-variant-numeric:tabular-nums}
.bot-stream .personal-panel{container-type:inline-size;--thread-width:760px;font:12.5px/1.55 var(--sans);font-variant-numeric:tabular-nums}
.bot-tools{flex:none;padding:0 10px;gap:3px}
.bot-tools>span{margin-right:auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;padding-left:5px}
.bot-tools .personal-brief{width:auto;height:26px;margin:0}
.bot-tools .personal-brief strong{color:inherit;font:inherit}
.bot-tools .personal-brief :is(.icon,span){display:none}
.bot-tools button[aria-expanded=true]{background:var(--ui-soft);color:var(--ui-text)}
.bot-tools button{padding:0 6px;font-size:12px}
.bot-intro{display:flex;flex-direction:column;align-items:flex-start;gap:5px;width:min(100% - 32px,672px);margin:auto auto 12px;color:var(--ui-dim)}
.bot-intro strong{font-size:13.5px;font-weight:500;color:var(--ui-text);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bot-intro span:empty{display:none}
.bot-intro>div{display:flex;gap:6px;flex-wrap:wrap;margin-top:7px}
.bot-intro button{background:var(--ui-soft);height:32px}
.bot-intro button:enabled:hover{color:var(--ui-text);background:var(--ui-line)}
.bot-stream .personal-panel .personal-chat .personal-entry,.bot-stream .personal-chat .personal-transcript{max-width:704px;padding:12px 16px 16px}
.bot-stream .personal-panel .personal-chat[data-empty=true] .personal-entry{margin-top:0;margin-bottom:auto}
.bot-stream .personal-chat .personal-transcript{gap:16px;overflow-wrap:anywhere}
.bot-stream .personal-transcript .personal-turn{gap:10px}
.bot-stream .personal-user{border-radius:10px;background:var(--ui-soft);font-size:12.5px;box-shadow:none;padding:8px 12px}
.bot-stream :is(.personal-markdown,.personal-markdown p,.personal-agent,.personal-evidence){font-size:12.5px;line-height:1.65}
.bot-stream .personal-markdown :is(h1,h2,h3,h4,h5,h6,strong){font-size:13.5px;font-weight:500}
.bot-stream .personal-markdown :is(code,pre){font-size:11.5px;border:0;box-shadow:none}
.bot-stream .personal-cards{padding:0;overflow:hidden;border:1px solid var(--ui-line);border-radius:8px;background:var(--ui-soft)}
.bot-stream .personal-cards [data-tone=active]{--tone:var(--warn)}
.bot-stream .personal-cards [data-tone=done]{--tone:var(--success)}
.bot-stream .personal-cards .personal-agent-head:before{animation:none;box-shadow:none}
.bot-stream .personal-cards .personal-agent{background:transparent;border:0;border-radius:0;box-shadow:none;animation:none;padding:7px 10px}
.bot-stream .personal-agent+.personal-agent{border-top:1px solid var(--ui-line)}
.bot-stream .personal-agent-head .bot-open{flex:1;padding:0;text-align:left;display:block;overflow:hidden;text-overflow:ellipsis;font-weight:500;min-width:0}
.bot-stream .personal-agent-head small{background:transparent;color:var(--ui-dim)}
.bot-stream .personal-agent>code,.bot-stream .personal-agent-context{color:var(--ui-dim);font-size:11.5px}
.bot-stream .personal-panel .personal-composer{display:flex;flex-direction:column;border-radius:10px;border:1px solid var(--aui-border-strong);background:var(--aui-overlay);box-shadow:0 1px 2px var(--ui-line);transition:none}
.bot-stream .personal-composer:focus-within{border-color:var(--faint)}
.bot-stream .personal-composer textarea{font:12.5px/1.55 var(--sans);padding:12px;min-height:68px}
.bot-stream .personal-toolbar{padding:4px 8px 8px;gap:3px}
.bot-stream .personal-toolbar button{font-size:12.5px;height:26px;min-height:0;border-radius:7px}
.bot-stream .personal-toolbar .icon{width:14px;height:14px}
.bot-stream .personal-attachments:not(:empty){order:1;background:var(--ui-soft);padding:5px 10px;min-height:34px;border-radius:0 0 9px 9px;align-items:center}
.bot-stream .personal-attachments .personal-context{color:var(--ui-dim);padding:0;background:none;font-size:11.5px}
.bot-stream .personal-toolbar :is(.personal-mic,.personal-send,.personal-stop){width:26px;padding:0}
.bot-stream .personal-toolbar .personal-stop{background:var(--ui-soft);color:var(--ui-text)}
@container(max-width:760px){.bot-rail{position:absolute;right:0;inset-block:0;z-index:4;width:min(250px,100%)}}
@container(max-width:390px){.bot-stream .personal-toolbar .personal-pick-skill{font-size:0;gap:0}.bot-intro button{padding:0 6px}.bot-stream .personal-toolbar .bot-engine{max-width:70px;padding:0}}
`

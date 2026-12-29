import {useCallback, useEffect, useMemo, useState} from 'react'
import {agentApi, errorText, inboxSnapshot, permissionSnapshot, readStorage} from '../api'
import {displayIdentity, isLiveTerminal, terminalName} from '../agentLabels'
import {ConsoleMarkdown} from '../ConsoleMarkdown'
import {activityTime, bareStatus, buildTimeline, ConsoleActivity, consoleParts, toolsNotice} from '../HerdrActivity'
import {HerdrScreen} from '../HerdrScreen'
import {sessionOffline, useBotMachine} from '../machineBot'
import {getLocale, tr} from '../i18n.ts'
import {checkedPrices, estimatedUSD, priceKey} from '../fleetModel'
import {UsageMeter} from '../UsageMeter'
import {canLink, canVisit, inboxKey, type InboxRow} from '../inboxModel'
import {MobileTerminal} from '../MobileTerminal'
import {useExecution} from '../PersonalExecution'
import {sessionState} from '../PersonalSessions'
import type {AgentController} from '../useAgentCards'
import type {Board} from '../WalkLayer'
import {groupLabel} from '../groupState'
import {useSessionDraft} from '../WorkspaceDrafts'
import {Composer, TerminalKeys, DecisionInbox, DropdownMenu} from '../ui'
import {useFollowOutput} from '../useFollowOutput'

type InspectorTab = 'activity' | 'terminal'

export interface SessionInspectorProps {
  row: InboxRow
  stale?: boolean
  initialTab?: InspectorTab
  board: Board
  agents: AgentController
  onRefresh: () => void
  onDismiss?: () => void
  onRemove?: () => Promise<void>
}

export function sessionBadge(row: InboxRow): {tone: 'warning' | 'danger' | 'info' | 'success' | 'neutral'; label: string; live: boolean} {
  if (!isLiveTerminal(row.terminal) || row.exit_code != null) {
    const code = row.exit_code
    return {
      tone: 'neutral',
      label: code ? `${tr('已退出')} (${code})` : tr('已退出'),
      live: false,
    }
  }
  if (row.status === 'blocked') return {tone: 'warning', label: tr('待确认'), live: false}
  if (row.status === 'error') return {tone: 'danger', label: tr('异常'), live: false}
  if (row.status === 'working') return {tone: 'info', label: tr('运行中'), live: true}
  if (row.status === 'done' || row.status === 'finished') return {tone: 'success', label: tr('已完成'), live: false}
  return {tone: 'neutral', label: tr('空闲'), live: false}
}

export function SessionInspector({row, stale, initialTab, board, agents, onRefresh, onDismiss, onRemove}: SessionInspectorProps) {
  const t = row.terminal
  const sessionKey = inboxKey(t)
  const {hosts} = useBotMachine()
  const offline = sessionOffline(row, hosts)
  const live = isLiveTerminal(t) && row.exit_code == null
  const isAgentSession = !live || !!t.agent || !!t.turn ||
    /^(codex|claude|agy|gemini|cursor|aider|opencode)/i.test(t.program || '')
  const [tab, setTab] = useState<InspectorTab>(initialTab ?? (isAgentSession ? 'activity' : 'terminal'))
  const [ended, setEnded] = useState(false)
  const [sending, setSending] = useState(false)
  const [receipt, setReceipt] = useState<{text: string; error?: boolean}>()
  const [linking, setLinking] = useState(false)
  const [removing, setRemoving] = useState(false)
  const {setViewport, pinned, jump} = useFollowOutput()
  const end = useCallback(() => setEnded(true), [])

  const {draft: {text: input, sent}, update: updateDraft} = useSessionDraft(sessionKey)
  const exec = useExecution(t.address, {session: sessionKey, live: !offline && live && !ended, fetchOnce: !offline})
  const data = exec.data
  const snapshot = useMemo(() => (live && !offline && !ended ? inboxSnapshot(row) : undefined), [live, offline, ended, row])
  const groups = useMemo(() => new Map(board.walk.groups.map(g => [g.id, groupLabel(g)])), [board.walk.groups])
  const allGroupNames = useMemo(() => new Map(board.walk.allGroups.map(g => [g.id, groupLabel(g)])), [board.walk.allGroups])

  const badge = sessionBadge(row)
  const title = terminalName(t)
  const machineLabel = t.machine ? tr('客户端 · {0}', t.machine) : tr('服务端')
  const linkable = live && canLink(row, allGroupNames)
  const visitableOtherGroup = live && canVisit(row, groups) && t.group_id !== board.walk.group.id
  const canAttach = live && !offline && !ended && row.current_vault && !!t.group_id

  const state = data?.agent.state || row.kind || t.status || row.status
  const running = badge.live && !stale && !offline && !ended && !exec.isError &&
    (!data || data.agent.state === 'working' || data.agent.state === 'running')
  const working = live && !ended && (state === 'working' || state === 'running' || state === 'pending')
  const waiting = live && !ended && state !== 'auth' && state !== 'needs_login' &&
    (sessionState(state).tone === 'blocked' || state === 'waiting' || state === 'attention')
  const permission = !!snapshot && (row.kind === 'permission' || t.status === 'permission')
  const verified = permissionSnapshot(snapshot, data)
  const prompt = permission ? (row.message || data?.detail || '') : ''

  const {parts, activeId} = useMemo(() => {
    const titles = new Set((data?.replies ?? []).map(reply => reply.text.trim()))
    if (prompt) titles.add(prompt.trim())
    const rows = (data?.events ?? []).filter(e => e.kind !== 'status' || !e.title || !titles.has(e.title.trim()))
    return consoleParts(rows, data?.tools ?? [], live && !ended && (working || state === 'live'), data?.agent.provider)
  }, [data?.events, data?.tools, data?.replies, data?.agent.provider, prompt, live, ended, working, state])

  const timeline = useMemo(
    () => buildTimeline(sent, parts, data?.replies),
    [sent, parts, data?.replies],
  )

  const step = data?.detail || (waiting ? row.message : '')
  const detail = !bareStatus(step) && step !== prompt &&
    !(data?.replies ?? []).some(r => r.text.trim() === step?.trim()) &&
    !(data?.events ?? []).some(e => e.title === step)
    ? step
    : ''
  const fallbackMessage = row.message &&
    row.message !== prompt &&
    row.message !== detail &&
    !(data?.replies ?? []).some(r => r.text.trim() === row.message?.trim())
    ? row.message
    : ''
  const toolsIssue = toolsNotice(data?.tools_issue)
  const hasTimelineContent = timeline.length > 0 || !!detail || !!fallbackMessage || !!prompt

  async function send(action: {text: string} | {keys: string[]}) {
    if (!snapshot || sending) return false
    setSending(true)
    setReceipt(undefined)
    const sentItem = 'text' in action
      ? {id: `desktop-${Date.now()}-${sent.length}`, at: Date.now(), text: action.text, pending: true}
      : undefined
    if (sentItem) {
      updateDraft(cur => ({text: '', sent: [...cur.sent, sentItem]}))
    }
    try {
      const res = await agentApi.sendInboxInput(snapshot, action)
      if (!res?.ok) throw new Error(tr('发送失败，请重试。'))
      if (sentItem) {
        updateDraft(cur => ({
          sent: cur.sent.map(item => item.id === sentItem.id ? {...item, pending: false} : item),
        }))
      }
      setReceipt({text: `${tr('已发送')} ${activityTime(Date.now()).slice(0, 5)}`})
      onRefresh()
      void exec.refetch()
      return true
    } catch (e) {
      if (sentItem) {
        updateDraft(cur => ({
          text: sentItem.text,
          sent: cur.sent.filter(item => item.id !== sentItem.id),
        }))
      }
      setReceipt({text: errorText(e), error: true})
      return false
    } finally {
      setSending(false)
    }
  }

  function submitText() {
    const trimmed = input.trim()
    if (!trimmed || sending || !snapshot) return
    void send({text: trimmed})
  }

  async function handleLink() {
    if (!linkable || linking) return
    setLinking(true)
    setReceipt(undefined)
    try {
      await agents.bindTerminal(t.address, board.walk.group.id)
      await agents.refreshHerdr()
      onRefresh()
    } catch (e) {
      setReceipt({text: errorText(e), error: true})
    } finally {
      setLinking(false)
    }
  }

  async function handleRemove() {
    if (!onRemove || removing) return
    setRemoving(true)
    setReceipt(undefined)
    try {
      await onRemove()
    } catch (e) {
      setReceipt({text: errorText(e), error: true})
    } finally {
      setRemoving(false)
    }
  }

  const metrics = agents.herdr?.machines?.find(m => m.state === 'connected' &&
    (t.machine ? m.name === t.machine : m.local))?.metrics
  const usage = live && !offline && !ended && metrics?.activity?.details &&
    Date.now() - metrics.sample_ms <= 35000 && metrics.sample_ms >= (row.created_ms ?? 0)
    ? metrics.activity.usage?.find(u => t.address === (t.machine ? t.machine + '/' : '') + u.terminal) : undefined
  const [prices] = useState(() => checkedPrices(readStorage(priceKey, {})))
  const cost = usage && estimatedUSD(usage, prices)
  const terminal = tab === 'terminal' && live && !ended && !offline
  const decision = {
    id: JSON.stringify([sessionKey, snapshot?.instance]),
    title: prompt ? title : tr('需要授权'),
    detail: prompt || title,
  }
  return <div className="session-inspector">
    <style>{styles}</style>
    <header className="si-head">
      <div className="si-name">
        <strong title={title}>{running && <i className="agent-running" role="img" aria-label={badge.label}/>}{title}</strong>
        {(offline || !live || row.filter === 'attention') && <small>{offline ? tr('离线') : badge.label}</small>}
        <code>{[machineLabel, t.cwd && displayIdentity(t.cwd)].filter(Boolean).join(' / ')}</code>
      </div>
      <div className="si-actions">
        <div className="ai-toggle">
          <button type="button" aria-pressed={!terminal} onClick={() => setTab('activity')}>{tr('消息')}</button>
          <button type="button" aria-pressed={terminal} disabled={!live || ended || offline} onClick={() => setTab('terminal')}>{tr('终端')}</button>
        </div>
        {(linkable || visitableOtherGroup || onDismiss || onRemove) && <DropdownMenu label={tr('详情')}
          button={{children: '…'}} actions={[
            ...(linkable ? [{label: tr('关联到当前组'), disabled: linking || offline, run: () => void handleLink()}] : []),
            ...(visitableOtherGroup ? [{label: tr('切换到所属组'), run: () => board.walk.selectGroup(t.group_id!)}] : []),
            ...(onDismiss ? [{label: tr('忽略'), run: onDismiss}] : []),
            ...(onRemove ? [{label: live ? tr('结束终端') : tr('移除记录'), disabled: removing || offline, run: () => void handleRemove()}] : []),
          ]}/>}
      </div>
    </header>
    {usage?.tokens != null && <div className="si-usage">
      {usage.model && <code title={usage.model}>{usage.model}</code>}
      <UsageMeter usage={usage}/>
      <span>{usage.tokens.toLocaleString(getLocale())} Token</span>
      {cost != null && <span title={tr('估算成本')}>≈ {cost > 0 && cost < 0.0001 ? '< $0.0001' : '$' + cost.toFixed(4)}</span>}
    </div>}
    {terminal ? <div className="si-pty">
      {canAttach ? <AttachedTerminal row={row} root={board.walk.root}/> : <WatchTerminal row={row} end={end}/>}
    </div> :
      <div key={sessionKey} className="si-scroll" ref={setViewport} role="log" aria-label={tr('消息')}>
        <div className="si-log">
          {timeline.map(item => item.kind === 'activity'
            ? <ConsoleActivity key={item.id} parts={item.parts} activeId={activeId} terminal={() => setTab('terminal')}
              retry={snapshot && isAgentSession && !waiting && !working && !sending ? text => send({text}) : undefined}/>
            : <article key={item.id} data-role={item.kind}>
              <div className="si-meta">{item.kind === 'user' ? tr('你') : data?.agent.provider || t.agent || 'Agent'}
                <time>{activityTime(item.at)}</time>
                {item.kind === 'user' && item.pending && tr('发送中…')}
              </div>
              {item.kind === 'user' ? <div className="si-user">{item.text}</div> : <ConsoleMarkdown text={item.text}/>}
            </article>)}
          {fallbackMessage && !data?.replies?.length && <ConsoleMarkdown text={fallbackMessage}/>}
          {detail && <ConsoleMarkdown text={displayIdentity(detail)}/>}
          {!offline && toolsIssue && <p>{toolsIssue}</p>}
          {!hasTimelineContent && <p>{offline ? tr('离线') : exec.isPending ? tr('正在读取执行状态…') : tr('等待第一条消息')}</p>}
          {ended && <p role="status">{tr('终端已断开')}</p>}
          {!pinned && <button className="si-jump" type="button" onClick={jump}>{tr('回到最新消息')}</button>}
        </div>
      </div>}
    <div className="si-bottom">
      <DecisionInbox key={sessionKey} decisions={permission ? [decision] : []} disabled={sending || !verified}
        onDecide={(_, approve) => !!verified && send({keys: [approve ? 'y' : 'n', 'enter']})}/>
      {permission && !verified && <span role="status">{tr('授权请求尚未核实，请刷新后重试。')}</span>}
      {!offline && receipt?.error && <span role="alert">{receipt.text}</span>}
      {live && !ended && !(terminal && canAttach) && <Composer className="si-compose"
        aria-label={tr('输入消息')} sendLabel={tr('发送')} value={input} pending={sending}
        placeholder={terminal ? tr('输入命令') : tr('发消息...')} blocked={permission || !snapshot}
        onEdit={text => updateDraft({text})} onSend={submitText} tools={
          <TerminalKeys locked={!snapshot || sending} blocked={!snapshot || sending} send={key => void send({keys: [key]})} />
        } />}
    </div>
  </div>
}

// The read-only stream stays attached across status polls for this instance.
function WatchTerminal({row, end}: {row: InboxRow; end: () => void}) {
  const [session] = useState(row)
  return <MobileTerminal session={session} end={end}/>
}

// This view owns the attachment only. Switching tabs must leave the PTY alive.
function AttachedTerminal({row, root}: {row: InboxRow; root: string}) {
  const {address, group_id} = row.terminal
  const [session, setSession] = useState<{id: string; generation: number}>()
  const [error, setError] = useState('')
  useEffect(() => {
    const id = 'cterm-' + Array.from(crypto.getRandomValues(new Uint32Array(3))).join('-')
    let disposed = false
    let attached = false
    const detach = () => {void agentApi.close(id).catch(() => {})}
    void agentApi.start({card_id: id, provider: 'herdr:terminal', vault_root: root, group_id, terminal: address}).then(info => {
      if (disposed) return detach()
      if (info.terminal !== address || !info.generation) {
        detach()
        setError(tr('终端连接失败'))
        return
      }
      attached = true
      setSession({id, generation: info.generation})
    }).catch(err => {if (!disposed) setError(errorText(err))})
    return () => {disposed = true; if (attached) detach()}
  }, [root, group_id, address])
  return session ? <HerdrScreen id={session.id} generation={session.generation} live={row.terminal}/>
    : <p role={error ? 'alert' : 'status'}>{error || tr('正在连接终端…')}</p>
}

const styles = `
.session-inspector,.si-pty,.si-log,.si-bottom{display:flex;flex-direction:column;min-width:0;min-height:0}
.session-inspector,.si-pty,.si-scroll{flex:1;min-height:0}
.si-head,.si-name,.si-actions,.si-meta{display:flex;align-items:center;gap:6px;min-width:0;color:var(--aui-muted)}
.si-head{padding:8px var(--aui-gutter) 12px;gap:10px;justify-content:space-between;flex-wrap:wrap}
.si-name{flex:1;flex-wrap:wrap;gap:3px 10px}
.si-name strong,.si-name code,.si-compose footer span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.si-name strong{font-size:13.5px;font-weight:500;color:var(--aui-ink);max-width:100%}
.si-name code{width:100%;font:12px var(--aui-font-mono);font-variant-numeric:tabular-nums}
.si-actions{flex-wrap:wrap;gap:3px}
.si-actions button{padding-inline:7px}
.si-usage{display:flex;width:min(var(--aui-flow),100% - 40px);margin-inline:auto;overflow:auto;align-items:center;height:32px;flex:none;gap:8px;padding:0 12px;font:12px var(--aui-font-mono);font-variant-numeric:tabular-nums;color:var(--aui-muted);white-space:nowrap}
.si-usage code{min-width:0;max-width:35%;overflow:hidden;text-overflow:ellipsis}
.si-scroll{overflow:auto;overscroll-behavior:contain}
.si-log,.si-bottom{width:min(var(--aui-flow),100% - 40px);margin:0 auto;gap:var(--aui-inset)}
.si-log{padding:var(--aui-space) 0;gap:var(--aui-section-gap);user-select:text;font:15px/var(--aui-leading) var(--aui-font);overflow-wrap:anywhere}
.si-meta{font-size:12px;font-variant-numeric:tabular-nums;margin-bottom:4px}
.si-meta time{font-family:var(--aui-font-mono)}
.si-log article[data-role=user]{align-self:flex-end;max-width:86%}
.si-log article[data-role=user] .si-meta{justify-content:flex-end}
.si-user{padding:8px 12px;white-space:pre-wrap;border-radius:var(--aui-radius-lg);background:var(--aui-subtle)}
.si-log :is(h1,h2,h3,h4,h5,h6,b,strong){font-size:13.5px;font-weight:500}
.si-log :is(code,pre){font-size:11.5px;overflow:auto;border:none;box-shadow:none}
.si-log .console-activity{margin:0}
.si-log>p{color:var(--aui-muted)}
.si-jump{position:sticky;bottom:8px;align-self:center;background:var(--aui-surface)}
.si-bottom:not(:empty){padding:8px 0 14px;max-height:55%;overflow:auto}
.si-compose footer button[type=button]{padding:0 6px;font:12px var(--aui-font-mono)}
.si-compose footer span{margin-left:auto;padding-right:6px}
.si-pty .herdr-info{height:34px;font-variant-numeric:tabular-nums}
.si-pty .herdr-info button{border-radius:var(--aui-radius)}
.si-pty .herdr-info button[aria-pressed=true]{color:inherit;background:var(--aui-terminal-hover)}
.si-pty .herdr-info button[data-pending=true]::before{width:6px;height:6px;background:var(--aui-success)}
.si-pty .mobile-screen{flex:1;min-height:0;overflow:auto;background:var(--aui-terminal-bg);color:var(--aui-terminal-fg)}
@container(max-width:720px){.si-head{display:block}.si-actions{margin-top:6px}.si-actions button{padding-inline:5px}.si-name strong{max-width:68%}}
`

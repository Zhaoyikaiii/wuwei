import {useCallback, useEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {agentApi, errorText, inboxSnapshot, permissionSnapshot, readStorage} from '../api'
import {displayIdentity, isLiveTerminal, terminalName} from '../agentLabels'
import {ConsoleMarkdown} from '../ConsoleMarkdown'
import {activityTime, bareStatus, buildTimeline, ConsoleActivity, consoleParts, toolsNotice} from '../HerdrActivity'
import {HerdrScreen} from '../HerdrScreen'
import {sessionOffline, useBotMachine} from '../machineBot'
import {getLocale, tr} from '../i18n.ts'
import {checkedPrices, estimatedUSD, priceKey} from '../fleetModel'
import {UsageMeter} from '../UsageMeter'
import {type InboxRow} from '../inboxModel'
import {MobileTerminal} from '../MobileTerminal'
import {useExecution} from '../PersonalExecution'
import {sessionState} from '../PersonalSessions'
import type {AgentController} from '../useAgentCards'
import type {Board} from '../WalkLayer'
import {agentKey, sessionBadge} from './agentFeed'
import {LiquidSelection} from '../ui/LiquidSelection'
import {AgentPortrait, AgentSpotlight} from './AgentPortrait'
import {SessionWorkspace} from './SessionWorkspace'
import type {ProjectSpace} from './ProjectSessions'
import {useSessionDraft} from '../WorkspaceDrafts'
import {Composer, TerminalKeys, DecisionInbox, DropdownMenu} from '../ui'
import {useFollowOutput} from '../useFollowOutput'

type InspectorTab = 'activity' | 'terminal'

export interface SessionInspectorProps {
  row: InboxRow
  space?: ProjectSpace
  motion?: boolean
  spotlight?: DOMRect
  setSpotlight?: (from?: DOMRect) => void
  workflow?: {running:boolean; label:string; status:string; open:()=>void; approval:ReactNode}
  stale?: boolean
  initialTab?: InspectorTab
  board: Board
  agents: AgentController
  onRefresh: () => void
  onDismiss?: () => void
  onRemove?: () => Promise<void>
}

export function SessionInspector({row, space, motion = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches, spotlight: origin, setSpotlight: updateOrigin, workflow, stale, initialTab, board, agents, onRefresh, onDismiss, onRemove}: SessionInspectorProps) {
  const [localOrigin, setLocalOrigin] = useState<DOMRect>()
  const spotlight = updateOrigin ? origin : localOrigin
  const setSpotlight = updateOrigin || setLocalOrigin
  const t = row.terminal
  const sessionKey = agentKey(board.walk.root,row)
  const {hosts} = useBotMachine()
  const offline = !!stale || sessionOffline(row, hosts)
  const live = isLiveTerminal(t) && row.exit_code == null
  const isAgentSession = !live || !!t.agent || !!t.turn || !!row.message || row.status === 'working' ||
    /^(codex|claude|agy|gemini|cursor|aider|opencode)/i.test(t.program || '')
  const [tab, setTab] = useState<InspectorTab>(initialTab ?? (isAgentSession ? 'activity' : 'terminal'))
  const [ended, setEnded] = useState(false)
  const messageField = useRef<HTMLTextAreaElement>(null)
  const [sending, setSending] = useState(false)
  const [receipt, setReceipt] = useState<{text: string; error?: boolean}>()
  const [removing, setRemoving] = useState(false)
  const {setViewport, pinned, jump} = useFollowOutput()
  const end = useCallback(() => setEnded(true), [])

  const {draft: {text: input, sent, images}, update: updateDraft} = useSessionDraft(sessionKey)
  const exec = useExecution(t.address, {session: sessionKey, live: !offline && live && !ended, fetchOnce: !offline})
  const result = exec.data
  const mismatch = !!result && ((result.pid != null && t.pid != null && result.pid !== t.pid)
    || (result.created_ms != null && row.created_ms != null && result.created_ms !== row.created_ms)
    || (result.agent.created_ms != null && row.created_ms != null && result.agent.created_ms !== row.created_ms)
    || !!(result.agent.machine && result.agent.machine !== (t.machine || 'local')))
  const data = mismatch ? undefined : result
  const snapshot = useMemo(() => (live && !offline && !ended && !mismatch ? inboxSnapshot(row) : undefined),
    [live,offline,ended,mismatch,row])
  const badge = sessionBadge(row)
  const title = terminalName(t)
  const machineLabel = t.machine && t.machine !== 'local' ? t.machine : tr('本机')
  const canAttach = live && !mismatch && !offline && !ended && row.current_vault && !!t.group_id

  const state = data?.agent.state || row.kind || t.status || row.status
  const running = badge.live && !mismatch && !offline && !ended && (!workflow || workflow.running) &&
    (!data || data.agent.state === 'working' || data.agent.state === 'running')
  const working = live && !ended && (state === 'working' || state === 'running' || state === 'pending')
  const waiting = live && !ended && state !== 'auth' && state !== 'needs_login' &&
    (sessionState(state).tone === 'blocked' || state === 'waiting' || state === 'attention')
  const permission = !!snapshot && !workflow?.approval && (row.kind === 'permission' || t.status === 'permission')
  const verified = permissionSnapshot(snapshot, data)
  const prompt = permission ? (row.message || data?.detail || '') : ''

  const showActiveCalls = live && !ended && !offline && !exec.isError && (working || state === 'live')
  const {parts, activeId} = useMemo(() => {
    const titles = new Set((data?.replies ?? []).map(reply => reply.text.trim()))
    if (prompt) titles.add(prompt.trim())
    const rows = (data?.events ?? []).filter(e => e.kind !== 'status' || !e.title || !titles.has(e.title.trim()))
    return consoleParts(rows, data?.tools ?? [], showActiveCalls, data?.agent.provider)
  }, [data?.events, data?.tools, data?.replies, data?.agent.provider, prompt, showActiveCalls])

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

  async function send(action: {text: string; images?: string[]} | {keys: string[]}) {
    if (!snapshot || sending) return false
    setSending(true)
    setReceipt(undefined)
    const sentItem = 'text' in action
      ? {id: `desktop-${Date.now()}-${sent.length}`, at: Date.now(), text: action.images?.length ? action.text + '\n' + tr('附图 {0} 张',action.images.length) : action.text, pending: true}
      : undefined
    if (sentItem) {
      updateDraft(cur => ({text: '', sent: [...cur.sent, sentItem]}))
    }
    try {
      const res = await agentApi.sendInboxInput(snapshot, action)
      if (!res?.ok) throw new Error(tr('发送失败，请重试。'))
      if (sentItem) {
        updateDraft(cur => ({
          images: undefined, sent: cur.sent.map(item => item.id === sentItem.id ? {...item, pending: false} : item),
        }))
      }
      setReceipt({text: `${tr('已发送')} ${activityTime(Date.now()).slice(0, 5)}`})
      onRefresh()
      void exec.refetch()
      return true
    } catch (e) {
      if (sentItem) {
        updateDraft(cur => ({
          text: 'text' in action ? action.text : sentItem.text,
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
    if ((!trimmed && !images?.length) || sending || !snapshot) return
    void send(images?.length ? {text: trimmed || tr('请查看图片'), images} : {text: trimmed})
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
  const terminal = tab === 'terminal' && !mismatch && live && !ended && !offline
  const decision = {
    id: JSON.stringify([sessionKey, snapshot?.instance]),
    title: prompt ? title : tr('需要授权'),
    detail: prompt || title,
  }
  const status = offline ? tr('离线') : ended ? tr('已断开') : mismatch ? tr('状态未知') :
    workflow?.status || (waiting ? tr('待确认') : badge.live && !running ? tr('状态未知') : badge.label)
  const progress = data?.agent.progress
  const turn = data?.turn ?? t.turn
  const pose = ended || !live || offline ? 'sleep' : running ? 'work' : waiting ? 'listen' : 'idle'
  const links = <>
    {space && <SessionWorkspace space={space} row={row} agents={agents} disabled={offline || ended || mismatch} refresh={onRefresh}/>}
    {workflow && <button type="button" className="si-run" onClick={workflow.open}>
      {tr('工作流')} · {workflow.label} ↗
    </button>}
  </>
  return <div className="session-inspector">
    <style>{styles}</style>
    {spotlight && <AgentSpotlight origin={spotlight} terminal={t} state={pose} animate={motion}
      close={() => setSpotlight()}>
      <strong>{title}</strong>
      <span className="ui-meta">{machineLabel} · {status}{running && !!progress && ' · ' + progress + '%'}{turn != null && ' · ' + tr('第 {0} 轮',turn)}</span>
      <div className="ap-actions">
        <button type="button" onClick={() => {setSpotlight(); setTab('activity'); requestAnimationFrame(() => messageField.current?.focus())}}>{tr('继续对话')}</button>
        <button type="button" disabled={!live || ended || offline || mismatch} onClick={() => {setSpotlight(); setTab('terminal')}}>{tr('查看终端')}</button>
      </div>
      {links}
      {(detail || row.message || prompt) && <p>{detail || row.message || prompt}</p>}
    </AgentSpotlight>}
    <header className="si-head">
      <div className="si-title">
        <AgentPortrait terminal={t} size={72} animate={motion && !spotlight} state={pose}
          label={tr('查看 {0} 的进度',title)} onActivate={setSpotlight}/>
        <div className="si-name">
          <strong title={title}>{title}</strong>
          <div className="si-status" role="status">
            {running && <i className="agent-running" aria-hidden="true"/>}
            <span>{status}</span>
            {running && progress != null && progress > 0 && progress <= 100 && <code>{progress}%</code>}
            <code title={machineLabel}>{machineLabel}</code>
            {turn != null && <code>{tr('第 {0} 轮',turn)}</code>}
          </div>
        </div>
        <div className="si-actions">
          <div className="ai-toggle">
            <LiquidSelection active={terminal}/>
            <button type="button" aria-pressed={!terminal} onClick={() => setTab('activity')}>{tr('消息')}</button>
            <button type="button" aria-pressed={terminal} disabled={!live || ended || offline || mismatch} onClick={() => setTab('terminal')}>{tr('终端')}</button>
          </div>
          {(onDismiss || onRemove) && <DropdownMenu label={tr('详情')}
            button={{children:'…'}} actions={[
              ...(onDismiss ? [{label:tr('忽略'),run:onDismiss}] : []),
              ...(onRemove ? [{label:live ? tr('结束终端') : tr('移除记录'),disabled:removing || offline || mismatch,run:() => void handleRemove()}] : []),
            ]}/>}
        </div>
      </div>
      <div className="si-links">
        {links}
        {t.cwd && <code className="ui-meta" title={t.cwd}>{displayIdentity(t.cwd)}</code>}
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
              retry={snapshot && isAgentSession && !waiting && !working && !workflow?.approval && !sending ? text => send({text}) : undefined}/>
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
      {workflow?.approval}
      {mismatch && <span role="alert">{tr('终端已变化，请刷新后重试')}</span>}
      {exec.isError && live && !offline && <button type="button" onClick={() => void exec.refetch()}>{tr('无法刷新会话状态')} · {tr('重试')}</button>}
      <DecisionInbox key={sessionKey} decisions={permission ? [decision] : []} disabled={sending || !verified}
        onDecide={(_, approve) => !!verified && send({keys: [approve ? 'y' : 'n', 'enter']})}/>
      {permission && !verified && <span role="status">{tr('授权请求尚未核实，请刷新后重试。')}</span>}
      {!offline && receipt?.error && <span role="alert">{receipt.text}</span>}
      {live && !ended && !(terminal && canAttach) && <Composer ref={messageField} className="si-compose"
        aria-label={tr('输入消息')} sendLabel={tr('发送')} value={input} pending={sending} images={images} onImages={images?.length || (isAgentSession && !terminal && !permission && !waiting) ? images => updateDraft({images}) : undefined}
        placeholder={terminal ? tr('输入命令') : tr('发消息...')} blocked={!!workflow?.approval || permission || !snapshot || (!!images?.length && (waiting || terminal))}
        onEdit={text => updateDraft({text})} onSend={submitText} tools={camera => <>
          <TerminalKeys camera={camera} locked={!snapshot || sending} blocked={!snapshot || sending || !!workflow?.approval} send={key => void send({keys: [key]})} />
          <code className="ui-meta">{usage?.model || data?.agent.provider || t.agent || 'Agent'}</code>
        </>} />}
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
.session-inspector { container:session / inline-size; overflow:hidden; color:var(--aui-ink) }
.si-head,.si-log,.si-bottom { width:min(var(--aui-flow),100% - 80px); margin-inline:auto }
.si-head { padding:18px 0 12px; min-width:0; max-height:40%; overflow:auto; flex:none }
.si-title,.si-links,.si-status,.si-actions,.si-meta,.ai-toggle { display:flex; align-items:center; gap:8px; min-width:0; color:var(--aui-muted) }
.si-title { position:relative; gap:2px; justify-content:center; flex-direction:column }
.si-name { text-align:center; min-width:0; max-width:100% }
.si-name strong,.si-links>code,.si-status code,.si-compose footer code { display:block; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; min-width:0 }
.si-name strong { font-size:22px; line-height:1.35; font-weight:600; letter-spacing:-.025em; color:var(--aui-ink) }
.si-status { justify-content:center; font-size:var(--aui-text-xs); margin-top:5px; color:var(--aui-nav); flex-wrap:wrap; gap:4px 10px }
.si-status .agent-running { margin:0 -4px 0 0 }
.si-status code { font:12px var(--font-mono); font-variant-numeric:tabular-nums; color:var(--aui-muted) }
.si-actions { position:absolute; right:0; top:0; flex:none; gap:4px }
.si-actions button { padding-inline:9px; color:var(--aui-nav); font-size:var(--aui-text-sm); height:32px; border-radius:var(--aui-radius-sm) }
.ai-toggle { background:var(--aui-control); border-radius:var(--aui-radius); padding:3px; gap:2px }
.ai-toggle button[aria-pressed=true] { color:var(--aui-highlight); font-weight:500 }
.si-links { justify-content:center; flex-wrap:wrap; margin-top:6px; gap:4px 12px }
.si-links>code { max-width:35%; min-width:min(100%,120px); text-align:right }
.si-links .si-run { font-size:var(--aui-text-sm); max-width:100%; overflow:hidden; text-overflow:ellipsis }
.si-user { white-space:pre-wrap; background:var(--aui-control); border-radius:var(--aui-radius-lg); padding:10px 16px }
.si-log article[data-role=user] { max-width:85%; align-self:flex-end }
.si-log article[data-role=user] .si-meta { justify-content:end }
.si-compose { background:var(--aui-compose) }
.si-compose .ui-compose-send:enabled { background:var(--aui-primary); color:var(--aui-on-primary); box-shadow:var(--aui-shadow-specular) }
.si-usage{display:flex;width:min(var(--aui-flow),100% - 40px);margin-inline:auto;overflow:auto;align-items:center;height:32px;flex:none;gap:8px;padding:0 12px;font:var(--aui-text-xs) var(--font-mono);font-variant-numeric:tabular-nums;color:var(--aui-muted);white-space:nowrap}
.si-usage code{min-width:0;max-width:35%;overflow:hidden;text-overflow:ellipsis}
.si-scroll{overflow:auto;overscroll-behavior:contain}
.si-log,.si-bottom{gap:var(--aui-inset)}
.si-log{padding:var(--aui-space) 0;gap:var(--aui-section-gap);user-select:text;font:var(--aui-text-base)/var(--aui-leading) var(--aui-font);overflow-wrap:anywhere}
.si-meta{font-size:var(--aui-text-xs);font-variant-numeric:tabular-nums;margin-bottom:4px}
.si-meta time{font-family:var(--font-mono)}
.si-log :is(h1,h2,h3,h4,h5,h6,b,strong){font-size:var(--aui-text-sm);font-weight:500}
.si-log :is(code,pre){font-size:var(--aui-text-xs);overflow:auto;border:none;}
.si-log .console-activity{margin:0}
.si-log>p{color:var(--aui-muted)}
.si-jump{position:sticky;bottom:8px;align-self:center;background:var(--aui-panel)}
.si-bottom:not(:empty){padding:8px 0 28px;max-height:48%;overflow:auto}
.si-compose footer button[type=button]{padding:0 6px;font:var(--aui-text-xs) var(--font-mono)}
.si-compose footer span{margin-left:auto;padding-right:6px}
.si-pty .herdr-info{height:34px;font-variant-numeric:tabular-nums}
.si-pty .herdr-info button{border-radius:var(--aui-radius)}
.si-pty .herdr-info button[aria-pressed=true]{color:inherit;background:var(--aui-terminal-hover)}
.si-pty .herdr-info button[data-pending=true]::before{width:6px;height:6px;background:var(--aui-success)}
.si-pty .mobile-screen{flex:1;min-height:0;overflow:auto;background:var(--aui-ansi-background);color:var(--aui-ansi-foreground)}
@container session (max-width:700px) {
  .si-head,.si-log,.si-bottom { width:calc(100% - 40px) }
  .si-head { padding:16px 0 8px }
  .si-name strong { font-size:18px }
  .si-title { gap:6px; flex-wrap:wrap }
  .si-actions { position:static }
  .si-actions button { padding-inline:6px }
  .si-links>code { text-align:left }
  .si-bottom:not(:empty) { padding-bottom:12px }
}
@container session (max-width:390px) {
  .si-head,.si-log,.si-bottom { width:calc(100% - 24px) }
  .si-actions { width:100%; justify-content:space-between }
  .si-links>code { display:none }
  .si-links { margin-top:4px }
}
`

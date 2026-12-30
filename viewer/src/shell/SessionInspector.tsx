import {useCallback, useEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {useQuery} from '@tanstack/react-query'
import {agentApi, errorText, inboxSnapshot, permissionSnapshot, readStorage, readVaultNote} from '../api'
import {displayIdentity, isLiveTerminal, terminalName} from '../agentLabels'
import {ConsoleMarkdown} from '../ConsoleMarkdown'
import {activityTime, bareStatus, buildTimeline, ConsoleActivity, consoleParts, toolsNotice} from '../HerdrActivity'
import {HerdrScreen} from '../HerdrScreen'
import {Icon} from '../Icon'
import {sessionOffline, useBotMachine} from '../machineBot'
import {getLocale, tr} from '../i18n.ts'
import {checkedPrices, estimatedUSD, priceKey} from '../fleetModel'
import {activeSession, inboxKey, type InboxRow} from '../inboxModel'
import type {useHerdrInbox} from '../Inbox'
import {MobileTerminal} from '../MobileTerminal'
import {useExecution} from '../PersonalExecution'
import {sessionState} from '../PersonalSessions'
import {useProjects} from '../ProjectControls'
import type {AgentController} from '../useAgentCards'
import type {Board} from '../WalkLayer'
import {agentKey, sessionBadge} from './agentFeed'
import {AgentSpotlight} from './AgentPortrait'
import {useDismissedSessions} from './dismissedSessions'
import {SessionCompare} from './SessionCompare'
import {SessionHandoff} from './SessionHandoff'
import {rankPeerSessions} from './sessionHandoffModel'
import {SessionWorkspace} from './SessionWorkspace'
import type {ProjectSpace} from './ProjectSessions'
import {useSessionDraft} from '../WorkspaceDrafts'
import {Composer, TerminalKeys, DecisionInbox, DropdownMenu, IconButton, PathLabel} from '../ui'
import {useFollowOutput} from '../useFollowOutput'

type SplitTab = 'none' | 'terminal' | 'context' | 'compare' | 'handoff'

export interface SessionInspectorProps {
  row: InboxRow
  space?: ProjectSpace
  inbox?: ReturnType<typeof useHerdrInbox>
  pick?: (key: string) => void
  sidebarCollapsed?: boolean
  onToggleSidebar?: () => void
  initialDrawer?: 'handoff' | 'compare' | 'terminal' | 'context'
  onHandoffTarget?: (key: string) => void
  motion?: boolean
  spotlight?: DOMRect
  setSpotlight?: (from?: DOMRect) => void
  workflow?: {running:boolean; label:string; status:string; open:()=>void; approval:ReactNode}
  stale?: boolean
  initialTab?: 'activity' | 'terminal'
  board: Board
  agents: AgentController
  onRefresh: () => void
  onDismiss?: () => void
  onRemove?: () => Promise<void>
}

export function SessionInspector({
  row,
  space,
  inbox,
  pick,
  sidebarCollapsed,
  onToggleSidebar,
  initialDrawer,
  onHandoffTarget,
  motion = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
  spotlight: origin,
  setSpotlight: updateOrigin,
  workflow,
  stale,
  initialTab,
  board,
  agents,
  onRefresh,
  onDismiss,
  onRemove,
}: SessionInspectorProps) {
  const [localOrigin, setLocalOrigin] = useState<DOMRect>()
  const spotlight = updateOrigin ? origin : localOrigin
  const setSpotlight = updateOrigin || setLocalOrigin
  const t = row.terminal
  const sessionKey = agentKey(board.walk.root, row)
  const {hosts} = useBotMachine()
  const dismissed = useDismissedSessions()
  const projects = useProjects()
  const offline = !!stale || sessionOffline(row, hosts)
  const live = isLiveTerminal(t) && row.exit_code == null
  const isAgentSession = !live || !!t.agent || !!t.turn || !!row.message || row.status === 'working' ||
    /^(codex|claude|agy|gemini|cursor|aider|opencode)/i.test(t.program || '')
  const [splitTab, setSplitTab] = useState<SplitTab>(
    initialDrawer ?? (initialTab === 'terminal' ? 'terminal' : 'none'),
  )
  const [comparePeerKey, setComparePeerKey] = useState<string>()
  const [tracesCollapsed, setTracesCollapsed] = useState(false)
  const [ended, setEnded] = useState(false)
  const messageField = useRef<HTMLTextAreaElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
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
    [live, offline, ended, mismatch, row])
  const badge = sessionBadge(row)
  const title = terminalName(t)
  const machineLabel = t.machine && t.machine !== 'local' ? t.machine : tr('本机')
  const canAttach = live && !mismatch && !offline && !ended && row.current_vault && !!t.group_id
  const canShowTerminal = !mismatch && live && !ended && !offline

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
      ? {id: `desktop-${Date.now()}-${sent.length}`, at: Date.now(), text: action.images?.length ? action.text + '\n' + tr('附图 {0} 张', action.images.length) : action.text, pending: true}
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
  const peers = useMemo(
    () => inbox ? rankPeerSessions(row, inbox.rows.filter(r => activeSession(r) && !dismissed.has(inboxKey(r.terminal))), r => inboxKey(r.terminal)) : [],
    [inbox, row, dismissed],
  )
  const latestReply = data?.replies?.at(-1)?.text || fallbackMessage
  const taskPath = projects?.taskPaths?.get(row)
  const pendingCount = Number(permission) + Number(!!workflow?.approval)
  const contextCount = Number(!!taskPath) + Number(!!t.cwd) + Number(!!workflow)
  const meterPct = running && progress != null && progress > 0 && progress <= 100
    ? Math.round(progress)
    : undefined
  const modelLabel = usage?.model || data?.agent.provider || t.agent || 'Agent'
  const shellOnlyCenter = !isAgentSession && canShowTerminal && splitTab === 'none'
  const toggleSplit = (next: Exclude<SplitTab, 'none'>) => setSplitTab(cur => cur === next ? 'none' : next)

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
      <span className="ui-meta">{machineLabel} · {status}{meterPct != null && ' · ' + meterPct + '%'}{turn != null && ' · ' + tr('第 {0} 轮', turn)}</span>
      <div className="ap-actions">
        <button type="button" onClick={() => {setSpotlight(); setSplitTab('none'); requestAnimationFrame(() => messageField.current?.focus())}}>{tr('继续对话')}</button>
        <button type="button" disabled={!canShowTerminal} onClick={() => {setSpotlight(); setSplitTab('terminal')}}>{tr('查看终端')}</button>
      </div>
      {links}
      {(detail || row.message || prompt) && <p>{detail || row.message || prompt}</p>}
    </AgentSpotlight>}

    <header className="si-topbar">
      <div className="si-title">
        {onToggleSidebar && <button type="button" className="icon-button si-bar-btn"
          aria-label={sidebarCollapsed ? tr('展开导航栏') : tr('收起导航栏')}
          title={sidebarCollapsed ? tr('展开导航栏') : tr('收起导航栏')}
          aria-expanded={!sidebarCollapsed} onClick={onToggleSidebar}>
          <Icon name="panelLeft"/>
        </button>}
        <div className="si-name">
          <strong title={title}>{title}</strong>
          <div className="si-workspace-inline">{links}</div>
          <div className="si-status" role="status">
            {running && <i className="agent-running" aria-hidden="true"/>}
            <span>{status}</span>
            {meterPct != null && <code>{meterPct}%</code>}
            {turn != null && <code>{tr('第 {0} 轮', turn)}</code>}
          </div>
        </div>
      </div>
      <div className="si-actions">
        {usage?.tokens != null ? <span className="si-meter ui-meta" title={[usage.model, usage.tokens.toLocaleString(getLocale()) + ' Token', cost != null ? '≈ $' + cost.toFixed(4) : ''].filter(Boolean).join(' · ')}>
          <svg className="si-ring" viewBox="0 0 18 18" aria-hidden="true">
            <circle cx="9" cy="9" r="7" fill="none" stroke="currentColor" strokeWidth="1.6" opacity="0.22"/>
            <circle cx="9" cy="9" r="7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeDasharray="30 14" strokeLinecap="round" transform="rotate(-90 9 9)"/>
          </svg>
          <span>{usage.tokens >= 1000 ? Math.round(usage.tokens / 1000) + 'k' : usage.tokens}</span>
        </span> : meterPct != null ? <span className="si-meter ui-meta">
          <svg className="si-ring" viewBox="0 0 18 18" aria-hidden="true">
            <circle cx="9" cy="9" r="7" fill="none" stroke="currentColor" strokeWidth="1.6" opacity="0.22"/>
            <circle cx="9" cy="9" r="7" fill="none" stroke="currentColor" strokeWidth="1.6" strokeDasharray={`${Math.round(44 * meterPct / 100)} 44`} strokeLinecap="round" transform="rotate(-90 9 9)"/>
          </svg>
          <span>{meterPct}%</span>
        </span> : <code className="si-model-pill ui-meta" title={machineLabel}>{machineLabel}</code>}
        <button type="button" className="icon-button si-bar-btn"
          aria-label={tracesCollapsed ? tr('展开执行记录') : tr('折叠执行记录')}
          title={tracesCollapsed ? tr('展开执行记录') : tr('折叠执行记录')}
          aria-pressed={tracesCollapsed} onClick={() => setTracesCollapsed(v => !v)}>
          <Icon name="chevrons"/>
        </button>
        <button type="button" className="icon-button si-bar-btn"
          aria-label={tr('检视分栏')} title={tr('检视分栏')}
          aria-expanded={splitTab !== 'none'} data-active={splitTab !== 'none' || undefined}
          onClick={() => setSplitTab(v => v === 'none' ? (canShowTerminal ? 'terminal' : 'context') : 'none')}>
          <Icon name="panelRight"/>
        </button>
        {(onDismiss || onRemove) && <DropdownMenu label={tr('详情')}
          button={{className: 'icon-button si-bar-btn', children: <Icon name="more"/>}} actions={[
            ...(onDismiss ? [{label: tr('忽略'), run: onDismiss}] : []),
            ...(onRemove ? [{label: live ? tr('结束终端') : tr('移除记录'), disabled: removing || offline || mismatch, run: () => void handleRemove()}] : []),
          ]}/>}
      </div>
    </header>

    <div className="si-body">
      <nav className="si-rail-left" aria-label={tr('工具与视图')}>
        <button type="button" className="si-rail-btn" aria-label={tr('对话流')} title={tr('对话流')}
          data-active={splitTab === 'none' || undefined} onClick={() => setSplitTab('none')}>
          <Icon name="bars"/>
        </button>
        <button type="button" className="si-rail-btn" aria-label={tr('待确认')} title={tr('待确认')}
          data-alert={pendingCount > 0 || undefined} onClick={() => bottomRef.current?.scrollIntoView({behavior: 'smooth'})}>
          <Icon name="flag"/>
          {pendingCount > 0 && <span className="si-rail-count">{pendingCount}</span>}
        </button>
        <button type="button" className="si-rail-btn" aria-label={tr('上下文')} title={tr('上下文')}
          data-active={splitTab === 'context' || undefined} onClick={() => toggleSplit('context')}>
          <Icon name="file"/>
          {contextCount > 0 && <span className="si-rail-count">{contextCount}</span>}
        </button>
        <button type="button" className="si-rail-btn" aria-label={tr('终端')} title={tr('终端')}
          disabled={!canShowTerminal} data-active={splitTab === 'terminal' || undefined} onClick={() => toggleSplit('terminal')}>
          <Icon name="terminal"/>
        </button>
        {space && inbox && pick && <button type="button" className="si-rail-btn" aria-label={tr('多轮对照')} title={tr('多轮对照')}
          disabled={!peers.length} data-active={splitTab === 'compare' || undefined} onClick={() => toggleSplit('compare')}>
          <Icon name="splitView"/>
          {peers.length > 0 && <span className="si-rail-count">{peers.length}</span>}
        </button>}
        {space && inbox && pick && <button type="button" className="si-rail-btn" aria-label={tr('换模型')} title={tr('换模型')}
          data-active={splitTab === 'handoff' || undefined} onClick={() => toggleSplit('handoff')}>
          <Icon name="filter"/>
        </button>}
      </nav>

      <div className="si-center">
        {shellOnlyCenter ? <div className="si-pty">
          {canAttach ? <AttachedTerminal row={row} root={board.walk.root}/> : <WatchTerminal row={row} end={end}/>}
        </div> : <div key={sessionKey} className="si-scroll" ref={setViewport} role="log" aria-label={tr('消息')}>
          <div className="si-log">
            {timeline.map(item => item.kind === 'activity'
              ? (tracesCollapsed
                ? <button key={item.id} type="button" className="si-trace-collapsed ui-meta" onClick={() => setTracesCollapsed(false)}>
                  {tr('已折叠 {0} 条执行记录', item.parts.length)}
                </button>
                : <ConsoleActivity key={item.id} parts={item.parts} activeId={activeId} terminal={() => setSplitTab('terminal')}
                  retry={snapshot && isAgentSession && !waiting && !working && !workflow?.approval && !sending ? text => send({text}) : undefined}/>)
              : <article key={item.id} data-role={item.kind}>
                {item.kind === 'user' ? <div className="si-user" title={activityTime(item.at)}>
                  {item.text}
                  {item.pending && <span className="si-pending-tag">{tr('发送中…')}</span>}
                </div> : <ConsoleMarkdown text={item.text}/>}
              </article>)}
            {fallbackMessage && !data?.replies?.length && <ConsoleMarkdown text={fallbackMessage}/>}
            {detail && <ConsoleMarkdown text={displayIdentity(detail)}/>}
            {!offline && toolsIssue && <p>{toolsIssue}</p>}
            {!hasTimelineContent && <p>{offline ? tr('离线') : exec.isPending ? tr('正在读取执行状态…') : tr('等待第一条消息')}</p>}
            {ended && <p role="status">{tr('终端已断开')}</p>}
            {!pinned && <button className="si-jump" type="button" onClick={jump}>{tr('回到最新消息')}</button>}
          </div>
        </div>}

        <div className="si-bottom" ref={bottomRef}>
          {workflow?.approval}
          {mismatch && <span role="alert">{tr('终端已变化，请刷新后重试')}</span>}
          {exec.isError && live && !offline && <button type="button" className="si-retry-btn" onClick={() => void exec.refetch()}>{tr('无法刷新会话状态')} · {tr('重试')}</button>}
          <DecisionInbox key={sessionKey} decisions={permission ? [decision] : []} disabled={sending || !verified}
            onDecide={(_, approve) => !!verified && send({keys: [approve ? 'y' : 'n', 'enter']})}/>
          {permission && !verified && <span role="status">{tr('授权请求尚未核实，请刷新后重试。')}</span>}
          {!offline && receipt?.error && <span role="alert">{receipt.text}</span>}
          {live && !ended && !(shellOnlyCenter && canAttach) && <>
            <Composer ref={messageField} className="si-compose"
              aria-label={tr('输入消息')} sendLabel={tr('发送')} value={input} pending={sending} images={images}
              onImages={images?.length || (isAgentSession && !shellOnlyCenter && !permission && !waiting) ? images => updateDraft({images}) : undefined}
              placeholder={shellOnlyCenter ? tr('输入命令') : tr('给 Agent 发消息')}
              blocked={!!workflow?.approval || permission || !snapshot || (!!images?.length && (waiting || shellOnlyCenter))}
              onEdit={text => updateDraft({text})} onSend={submitText}
              tools={camera => <TerminalKeys camera={camera} locked={!snapshot || sending} blocked={!snapshot || sending || !!workflow?.approval} send={key => void send({keys: [key]})} />}/>
            <div className="si-composer-bar">
              <div className="si-composer-tools">
                <button type="button" data-active={splitTab === 'terminal' || undefined} disabled={!canShowTerminal}
                  onClick={() => toggleSplit('terminal')}>{tr('终端')}</button>
                <button type="button" data-active={splitTab === 'context' || undefined}
                  onClick={() => toggleSplit('context')}>{tr('上下文')}</button>
                {space && inbox && pick && peers.length > 0 && <button type="button" data-active={splitTab === 'compare' || undefined}
                  onClick={() => toggleSplit('compare')}>{tr('对比')}</button>}
                {space && inbox && pick && <button type="button" data-active={splitTab === 'handoff' || undefined}
                  onClick={() => toggleSplit('handoff')}>{tr('换模型')}</button>}
              </div>
              <div className="si-composer-meta">
                {t.cwd && <code className="ui-meta si-cwd-hint" title={t.cwd}>{displayIdentity(t.cwd)}</code>}
                <code className="ui-meta">{modelLabel}</code>
              </div>
            </div>
          </>}
        </div>
      </div>

      {splitTab === 'none' && peers.length > 0 && space && inbox && pick && <aside className="si-rail-right" aria-label={tr('同行会话')}>
        {peers.slice(0, 6).map(peer => {
          const id = inboxKey(peer.terminal)
          const peerName = terminalName(peer.terminal)
          const peerLive = sessionBadge(peer).live && !sessionOffline(peer, hosts)
          const peerAttention = peer.filter === 'attention'
          const phase = peerAttention ? 'attention' : peerLive ? 'working' : 'idle'
          return <button key={id} type="button" className="si-rail-btn" aria-label={peerName}
            title={`${peerName} · ${sessionBadge(peer).label}`} onClick={() => {setComparePeerKey(id); setSplitTab('compare')}}>
            {peerLive && !peerAttention ? <i className="agent-running" aria-hidden="true"/>
              : <i className="al-glyph" data-phase={phase} aria-hidden="true"/>}
          </button>
        })}
      </aside>}

      {splitTab !== 'none' && <aside className="si-split-pane" aria-label={tr('检视分栏')}>
        <div className="si-split-tabs" role="tablist" aria-label={tr('检视分栏')}>
          <button type="button" role="tab" aria-selected={splitTab === 'terminal'} disabled={!canShowTerminal}
            onClick={() => setSplitTab('terminal')}>{tr('终端')}</button>
          <button type="button" role="tab" aria-selected={splitTab === 'context'}
            onClick={() => setSplitTab('context')}>{tr('上下文')}</button>
          {space && inbox && pick && peers.length > 0 && <button type="button" role="tab" aria-selected={splitTab === 'compare'}
            onClick={() => setSplitTab('compare')}>{tr('对比')}</button>}
          {space && inbox && pick && <button type="button" role="tab" aria-selected={splitTab === 'handoff'}
            onClick={() => setSplitTab('handoff')}>{tr('换模型')}</button>}
          <div className="si-split-close">
            <IconButton icon={<Icon name="close"/>} label={tr('关闭')} onClick={() => setSplitTab('none')}/>
          </div>
        </div>
        <div className="si-split-body">
          {splitTab === 'terminal' && <div className="si-pty">
            {canShowTerminal ? (canAttach ? <AttachedTerminal row={row} root={board.walk.root}/> : <WatchTerminal row={row} end={end}/>)
              : <p className="si-split-empty">{tr('终端已断开')}</p>}
          </div>}
          {splitTab === 'context' && <SessionContextPane root={board.walk.root} cwd={t.cwd} machine={machineLabel}
            model={modelLabel} taskPath={taskPath} links={links}/>}
          {splitTab === 'compare' && space && inbox && pick && peers.length > 0 && <SessionCompare
            key={comparePeerKey || 'first'} root={board.walk.root} current={row}
            currentModel={usage?.model} currentProvider={data?.agent.provider || t.agent} currentStatus={status}
            currentTurn={turn} currentReply={latestReply} peers={peers} initialPeerKey={comparePeerKey}
            embedded stale={stale} onPick={pick}
            onHandoffFrom={nextKey => {
              if (onHandoffTarget) onHandoffTarget(nextKey)
              else { pick(nextKey); setSplitTab('handoff') }
            }}
            onClose={() => setSplitTab('none')}/>}
          {splitTab === 'handoff' && space && inbox && pick && <SessionHandoff row={row} space={space} agents={agents}
            inbox={inbox} pick={pick} variant="sheet" currentModel={usage?.model}
            currentProvider={data?.agent.provider || t.agent} turn={turn} onClose={() => setSplitTab('none')}/>}
        </div>
      </aside>}
    </div>
  </div>
}

function SessionContextPane({root, cwd, machine, model, taskPath, links}: {
  root: string; cwd?: string; machine: string; model: string; taskPath?: string; links: ReactNode
}) {
  const note = useQuery({
    queryKey: ['session-context-note', root, taskPath],
    enabled: !!root && !!taskPath,
    retry: false,
    queryFn: ({signal}) => readVaultNote(root, taskPath!, signal),
  })
  return <div className="si-context-pane">
    <dl className="si-context-meta">
      <div><dt>{tr('机器')}</dt><dd><code className="ui-meta">{machine}</code></dd></div>
      <div><dt>{tr('模型')}</dt><dd><code className="ui-meta">{model}</code></dd></div>
      {cwd && <div><dt>{tr('目录')}</dt><dd><PathLabel path={cwd}/></dd></div>}
      {taskPath && <div><dt>{tr('任务')}</dt><dd><PathLabel path={taskPath}/></dd></div>}
    </dl>
    <div className="si-context-links">{links}</div>
    {taskPath ? (note.isPending ? <p className="si-split-empty" role="status">{tr('正在读取…')}</p>
      : note.data?.content ? <div className="si-context-doc"><ConsoleMarkdown text={note.data.content}/></div>
      : <p className="si-split-empty">{tr('无法读取笔记')}</p>)
      : <p className="si-split-empty">{tr('未关联任务笔记')}</p>}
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
.session-inspector,.si-center,.si-pty,.si-log,.si-bottom,.si-split-pane,.si-split-body{display:flex;flex-direction:column;min-width:0;min-height:0}
.session-inspector,.si-center,.si-pty,.si-scroll,.si-split-body{flex:1;min-height:0}
.session-inspector { position:relative; container:session / inline-size; overflow:hidden; background:var(--aui-surface); color:var(--aui-ink) }

/* 48px Single-Row Editorial Topbar */
.si-topbar { display:flex; align-items:center; justify-content:space-between; gap:10px; height:48px; padding:0 12px 0 10px; flex:none; border-bottom:1px solid var(--aui-border); background:var(--aui-surface) }
.si-title,.si-name,.si-status,.si-actions,.si-meter,.si-composer-bar,.si-composer-tools,.si-composer-meta { display:flex; align-items:center; min-width:0 }
.si-title { flex:1; gap:6px }
.si-name { flex:1; gap:8px; overflow:hidden }
.si-name > strong { flex:0 1 auto; min-width:0; font-size:15px; line-height:1.35; font-weight:600; letter-spacing:-.02em; color:var(--aui-ink); white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.si-workspace-inline { flex:0 1 auto; min-width:0; display:flex; align-items:center; gap:4px }
.si-workspace-inline .sw-link { flex-wrap:nowrap; font-size:var(--aui-text-xs) }
.si-workspace-inline .sw-link button { height:26px; font-size:var(--aui-text-xs); color:var(--aui-muted) }
.si-status { flex:none; gap:6px; font-size:var(--aui-text-xs); color:var(--aui-muted); white-space:nowrap }
.si-status .agent-running { margin:0 }
.si-status code { font:12px var(--font-mono); font-variant-numeric:tabular-nums; color:var(--aui-muted) }
.si-actions { flex:none; gap:4px; margin-inline-start:auto }
.si-bar-btn { width:30px; height:30px; color:var(--aui-nav); border-radius:var(--aui-radius-sm); background:transparent }
.si-bar-btn[aria-expanded=true]:not([data-active=true]) { background:transparent }
.si-bar-btn:hover,.si-bar-btn[data-active=true],.si-bar-btn[aria-pressed=true] { background:var(--aui-control); color:var(--aui-ink) }
.si-bar-btn .icon { width:16px; height:16px }
.si-meter { gap:5px; padding:0 6px; color:var(--aui-nav) }
.si-ring { width:16px; height:16px; flex:none }
.si-model-pill { padding:0 6px; color:var(--aui-muted); max-width:120px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }

/* Main Canvas Split Body + Dual 44px Floating Rails */
.si-body { position:relative; display:flex; flex:1; min-width:0; min-height:0; overflow:hidden }
.si-rail-left,.si-rail-right { width:44px; flex:none; display:flex; flex-direction:column; align-items:center; gap:8px; padding:12px 6px; background:var(--aui-surface) }
.si-rail-btn { position:relative; display:flex; flex-direction:column; align-items:center; justify-content:center; width:32px; min-height:32px; padding:4px 0; gap:2px; border-radius:var(--aui-radius); color:var(--aui-muted) }
.si-rail-btn:hover:enabled { background:var(--aui-row-hover); color:var(--aui-ink) }
.si-rail-btn[data-active=true] { background:var(--aui-control); color:var(--aui-ink) }
.si-rail-btn[data-alert=true] { color:var(--ui-al-amber-ink) }
.si-rail-btn:disabled { opacity:.35; cursor:default }
.si-rail-btn .icon { width:16px; height:16px }
.si-rail-btn .agent-running { margin:0 }
.si-rail-count { font:500 10px/1 var(--font-mono); font-variant-numeric:tabular-nums; color:inherit }

/* Centered 680px–700px Conversation Stream */
.si-scroll { overflow:auto; overscroll-behavior:contain }
.si-log,.si-bottom { width:min(700px,100% - 40px); margin-inline:auto }
.si-log { padding:28px 0 36px; gap:24px; user-select:text; font:var(--aui-text-base)/var(--aui-leading) var(--aui-font); overflow-wrap:anywhere }
.si-log article[data-role=user] { max-width:78%; align-self:flex-end }
.si-user { white-space:pre-wrap; background:var(--ui-si-bubble); border-radius:var(--aui-radius-lg); padding:11px 16px; font-size:var(--aui-text-base); line-height:1.65; color:var(--aui-ink) }
.si-pending-tag { display:block; margin-top:4px; font-size:var(--aui-text-xs); color:var(--aui-muted) }
.si-log :is(h1,h2,h3,h4,h5,h6,b,strong) { font-size:var(--aui-text-base); font-weight:600 }
.si-log :is(code,pre) { font-size:var(--aui-text-xs); overflow:auto; border:none }
.si-log .console-activity { margin:0; border-inline-start:2px solid var(--ui-si-rail); padding-inline-start:14px }
.si-trace-collapsed { align-self:flex-start; padding:4px 10px; border-radius:var(--aui-radius-sm); background:var(--aui-control); color:var(--aui-muted) }
.si-trace-collapsed:hover { color:var(--aui-ink) }
.si-log > p { color:var(--aui-muted) }
.si-jump { position:sticky; bottom:8px; align-self:center; padding:4px 12px; border-radius:var(--aui-radius); background:var(--aui-panel); color:var(--aui-ink); font-size:var(--aui-text-xs); box-shadow:var(--aui-shadow-paper) }

/* Two-Layer Quiet Bottom Composer */
.si-bottom { gap:10px; flex:none }
.si-bottom:not(:empty) { padding:4px 0 16px; max-height:46%; overflow:auto }
.si-retry-btn { align-self:center; padding:4px 10px; border-radius:var(--aui-radius-sm); font-size:var(--aui-text-xs); color:var(--aui-muted) }
.si-retry-btn:hover { background:var(--aui-row-hover); color:var(--aui-ink) }
.si-compose { background:var(--ui-si-bubble); border-color:transparent; box-shadow:none }
.si-compose:focus-within { border-color:var(--aui-border-strong) }
.si-compose .ui-compose-body { padding:12px 14px 10px }
.si-compose .ui-compose-send { border-radius:var(--aui-radius-round) }
.si-compose .ui-compose-send:enabled { background:var(--aui-primary); color:var(--aui-on-primary); box-shadow:var(--aui-shadow-specular) }
.si-compose footer button[type=button] { padding:0 6px; font:var(--aui-text-xs) var(--font-mono) }
.si-composer-bar { justify-content:space-between; gap:8px; flex-wrap:wrap; padding:0 4px }
.si-composer-tools { gap:4px; flex-wrap:wrap }
.si-composer-tools button { height:26px; padding:0 9px; border-radius:var(--aui-radius-sm); font-size:var(--aui-text-xs); color:var(--aui-muted) }
.si-composer-tools button:enabled:hover { background:var(--aui-row-hover); color:var(--aui-ink) }
.si-composer-tools button[data-active=true] { background:var(--aui-control); color:var(--aui-ink); font-weight:500 }
.si-composer-tools button:disabled { opacity:.4; cursor:default }
.si-composer-meta { gap:10px; margin-inline-start:auto; max-width:52% }
.si-composer-meta code { color:var(--aui-muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.si-cwd-hint { max-width:200px }

/* Seamless 1px Right Tabbed Split Inspector */
.si-split-pane { width:clamp(360px,42%,520px); flex:none; border-inline-start:1px solid var(--aui-border); background:var(--aui-surface); overflow:hidden }
.si-split-tabs { display:flex; align-items:center; gap:14px; height:40px; padding:0 12px 0 16px; flex:none; border-bottom:1px solid var(--aui-border) }
.si-split-tabs > button[role=tab] { position:relative; height:40px; padding:0 2px; font-size:var(--aui-text-sm); font-weight:500; color:var(--aui-muted) }
.si-split-tabs > button[role=tab]:enabled:hover { color:var(--aui-ink) }
.si-split-tabs > button[role=tab][aria-selected=true] { color:var(--aui-ink); font-weight:600 }
.si-split-tabs > button[role=tab][aria-selected=true]::after { content:""; position:absolute; left:0; right:0; bottom:0; height:2px; background:var(--aui-ink) }
.si-split-tabs > button[role=tab]:disabled { opacity:.4; cursor:default }
.si-split-close { margin-inline-start:auto }
.si-split-empty { padding:24px 16px; margin:0; font-size:var(--aui-text-sm); color:var(--aui-muted) }

/* Context Inspector Tab */
.si-context-pane { flex:1; min-height:0; overflow:auto; overscroll-behavior:contain; padding:16px; display:flex; flex-direction:column; gap:14px }
.si-context-meta { margin:0; display:grid; gap:6px; font-size:var(--aui-text-xs) }
.si-context-meta > div { display:grid; grid-template-columns:44px minmax(0,1fr); align-items:center; gap:8px }
.si-context-meta dt { color:var(--aui-muted) }
.si-context-meta dd { margin:0; min-width:0 }
.si-context-links { display:flex; flex-wrap:wrap; gap:6px }
.si-context-doc { padding-top:8px; font-size:var(--aui-text-sm); line-height:var(--aui-leading); user-select:text }

/* Terminal Styling inside Split or Center */
.si-pty .herdr-info { height:34px; font-variant-numeric:tabular-nums }
.si-pty .herdr-info button { border-radius:var(--aui-radius) }
.si-pty .herdr-info button[aria-pressed=true] { color:inherit; background:var(--aui-terminal-hover) }
.si-pty .herdr-info button[data-pending=true]::before { width:6px; height:6px; background:var(--aui-success) }
.si-pty .mobile-screen { flex:1; min-height:0; overflow:auto; background:var(--aui-ansi-background); color:var(--aui-ansi-foreground) }

@container session (max-width:860px) {
  .si-split-pane { position:absolute; inset:0 0 0 auto; width:min(420px,100%); z-index:6; box-shadow:var(--aui-shadow-popover) }
}
@container session (max-width:640px) {
  .si-rail-left,.si-rail-right,.si-cwd-hint,.si-workspace-inline { display:none }
  .si-log,.si-bottom { width:calc(100% - 28px) }
}
`

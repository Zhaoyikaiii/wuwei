import {useFollowOutput} from './useFollowOutput'
import {type ReactNode, useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {useQueryClient} from '@tanstack/react-query'
import {errorText, agentApi, inboxSnapshot, permissionSnapshot, type PersonalChatAgent} from './api'
import {displayIdentity, isLiveTerminal} from './agentLabels'
import {ChatImageGallery} from './ChatImages'
import {ConsoleMarkdown} from './ConsoleMarkdown'
import {useDesk} from './desk'
import {activityTime, bareStatus, buildTimeline, ConsoleActivity, consoleParts, toolsNotice} from './HerdrActivity'
import {Icon} from './Icon'
import {AgentPortrait, AgentSpotlight} from './shell/AgentPortrait'
import type {ProjectSpace} from './shell/ProjectSessions'
import {SessionHandoff} from './shell/SessionHandoff'
import {tr} from './i18n'
import {inboxQueryKey, type useHerdrInbox} from './Inbox'
import type {InboxRow} from './inboxModel'
import {MobileTerminal} from './MobileTerminal'
import {HerdrScreen} from './HerdrScreen'
import {mobileExecutionKey, useExecution} from './PersonalExecution'
import {matchesSession, sessionState} from './PersonalSessions'
import {Modal} from './Search'
import type {AgentController} from './useAgentCards'
import {useSessionDraft} from './WorkspaceDrafts'
import {isShellSession, terminalAgent} from './workspaceTerminal'
import {Composer, TerminalKeys} from './ui'

type Props = {
  origin?: DOMRect
  startInTerminal?: boolean
  workspace?: ReactNode
  space?: ProjectSpace
  agents?: AgentController
  onSelectRow?: (row: InboxRow) => void
  session: string; selected: InboxRow; current?: InboxRow; target?: PersonalChatAgent; connected: boolean
  title: string; machine: string; group?: string; inbox: ReturnType<typeof useHerdrInbox>
  refresh: () => void; close: () => void
}
type Sent = {id: string; at: number; text: string; images?: string[]; pending: boolean}
type Keys = ['enter' | 'esc' | 'ctrl+c'] | ['y' | 'n', 'enter']
type Delivery = {state: 'sending'} | {state: 'sent'; at: number} | {state: 'error'; issue?: string; key?: {keys: Keys; context: string}}
export type SessionDraft = {images?: string[]; text: string; shellCommand?: string; sent: Sent[]; delivery?: Delivery; refreshing?: boolean}
const offlineStates = new Set(['finished', 'removed', 'exited', 'disconnected', 'lost', 'offline'])

export function useKeyboardViewport<T extends HTMLElement = HTMLTextAreaElement>() {
  const input = useRef<T>(null)
  useEffect(() => {
    const viewport = window.visualViewport
    const dialog = input.current?.closest('dialog')
    if (!viewport || !dialog) return
    function fit() {
      if (!viewport || !dialog) return
      const fitViewport = viewport.scale === 1 && viewport.height > 0
      dialog.style.setProperty('--vv-height', fitViewport ? viewport.height + 'px' : '')
      dialog.style.setProperty('--vv-top', fitViewport ? viewport.offsetTop + 'px' : '')
    }
    fit()
    viewport.addEventListener('resize', fit)
    viewport.addEventListener('scroll', fit)
    return () => {
      viewport.removeEventListener('resize', fit)
      viewport.removeEventListener('scroll', fit)
      dialog.style.removeProperty('--vv-height')
      dialog.style.removeProperty('--vv-top')
    }
  }, [])
  return input
}

export function MobileSession({origin, session, workspace, space, agents, onSelectRow, selected, current, title, target, machine, group, inbox, connected, refresh, close, startInTerminal}: Props) {
  const {root} = useDesk()
  const [details, setDetails] = useState(false)
  const [handoffOpen, setHandoffOpen] = useState(false)
  const [terminal, setTerminal] = useState(startInTerminal === true)
  const [launchingAgent, setLaunchingAgent] = useState(startInTerminal === false)
  const [ended, setEnded] = useState(false)
  const end = useCallback(() => setEnded(true), [])
  const {terminal: t, status, current_vault, message, exit_code, kind} = current ?? selected
  const live = !!current && connected && isLiveTerminal(t) && exit_code == null && !offlineStates.has(t.status || '')
  const cache = useQueryClient()
  const query = useExecution(t.address, {session, live})
  const data = query.data
  const snapshot = current && inboxSnapshot(current)
  const changed = !current || !!(data && (
    (t.machine && data.agent.machine !== t.machine) || (data.agent.group_id && data.agent.group_id !== t.group_id) ||
    (data.pid != null && t.pid !== data.pid) || data.created_ms !== selected.created_ms ||
    (data.agent.created_ms != null && data.agent.created_ms !== selected.created_ms) ||
    (target?.created_ms && !matchesSession(data, target.id, target.machine, target.created_ms))))
  const stopped = data && (!data.agent.herdr || data.exit_code != null || offlineStates.has(data.agent.state))
  // Pausing the same query leaves its last verified history visible offline.
  const preview = !changed && snapshot && data && (!t.turn || !data.turn || data.turn >= t.turn) ? data : undefined
  const available = !!preview && live && !stopped && !query.isError && !query.isPaused && !inbox.query.isError
  const state = preview?.agent.state || kind || t.status || status
  const waiting = available && !ended && state !== 'auth' && state !== 'needs_login' &&
    (sessionState(state).tone === 'blocked' || state === 'waiting' || state === 'attention')
  const working = available && (state === 'working' || state === 'running' || state === 'pending')
  const turn = preview?.turn ?? t.turn
  const {events, tools, replies, messages: serverMessages} = preview ?? {}
  const cli = terminalAgent(t, preview)
  const provider = cli?.provider || preview?.agent.provider
  const foregroundShell = isShellSession(t, preview) && !['permission', 'question', 'auth'].includes(kind || '')
  const shell = foregroundShell && !launchingAgent
  // A newly launched Agent can briefly report its bootstrap shell. Once it
  // has launched, follow the foreground job in both directions.
  useEffect(() => {
    if (!available) return
    if (!foregroundShell) setLaunchingAgent(false)
    else if (launchingAgent) {
      const timer = window.setTimeout(() => setLaunchingAgent(false), 5000)
      return () => clearTimeout(timer)
    } else {
      setTerminal(false)
      setEnded(false)
    }
    return
  }, [available, foregroundShell, launchingAgent])
  const active = available && !ended && (working || state === 'live')
  const permission = state === 'permission' || kind === 'permission' || t.status === 'permission'
  const verified = available && !ended ? permissionSnapshot(snapshot, preview) : undefined
  const prompt = verified?.instance.message
  const {parts, activeId, latest} = useMemo(() => {
    const titles = new Set([
      ...(replies ?? []).map(reply => reply.text.trim()),
      ...(serverMessages ?? []).filter(m => m.role === 'assistant').map(m => m.text.trim()),
    ])
    if (prompt) titles.add(prompt)
    const rows = events?.filter(e => e.kind !== 'status' || !e.title || !titles.has(e.title.trim()))
    return consoleParts(rows ?? [], tools ?? [], active, provider)
  }, [events, tools, replies, serverMessages, prompt, active, provider])
  // Inbox messages can be the session's opening prompt, even hours later.
  const step = preview?.detail || (waiting ? message : '')
  const detail = !bareStatus(step) && step !== prompt && !replies?.some(r => r.text.trim() === step?.trim()) &&
    !events?.some(e => e.title === step) ? step : ''
  const toolsIssue = toolsNotice(preview?.tools_issue)
  const notice = changed ? tr('终端已变化，请刷新后重试') : inbox.query.isError || query.isError ? tr('刷新失败，以下为上次结果')
    : !live || stopped ? tr('会话已离线，保留历史供查看') : ended ? tr('终端已断开')
    : query.isPending ? tr('正在读取执行状态…') : !preview || preview.events_unavailable ? tr('暂时无法读取执行记录') : ''
  const thread = useKeyboardViewport<HTMLDivElement>()
  const input = useRef<HTMLTextAreaElement>(null)
  const {draft: {sent, text, shellCommand, images, delivery, refreshing}, update} = useSessionDraft(session)
  const sending = useRef(false)
  const unverified = permission && !verified
  const locked = !available || ended || !!refreshing || delivery?.state === 'sending'
  const inputLocked = locked || unverified
  const messages = useMemo(() => buildTimeline(sent, parts, replies, serverMessages), [sent, parts, replies, serverMessages])
  const keyContext = JSON.stringify([snapshot, turn, state, preview?.detail, events?.at(-1)])

  async function send(action: {text: string; images?: string[]} | {keys: Keys}) {
    const decision = 'keys' in action && action.keys.length === 2
    const expected = decision ? verified : snapshot
    if (!expected || locked || sending.current) return
    if (unverified && ('text' in action || action.keys[0] !== 'ctrl+c')) return
    const inboxKey = inboxQueryKey(root)
    const executionKey = mobileExecutionKey(t.address, session)
    // Query notifications can arrive after a poll has already updated the cache.
    if (decision) {
      const currentInbox = cache.getQueryState(inboxKey)
      const execution = cache.getQueryState(executionKey)
      if (currentInbox?.status !== 'success' || currentInbox.isInvalidated || currentInbox.data !== inbox.query.data ||
          execution?.status !== 'success' || execution.isInvalidated || execution.data !== data) return
    }
    sending.current = true
    const item = 'text' in action ? {
      text: action.images?.length ? action.text + '\n' + tr('附图 {0} 张', action.images.length) : action.text,
      images: action.images?.length ? [...action.images] : undefined,
      id: 'mobile-' + sent.length, at: Date.now(), pending: true,
    } : undefined
    update({delivery: {state: 'sending'}, sent: item ? [...sent, item] : sent, text: 'text' in action ? '' : text})
    try {
      const result = await agentApi.sendInboxInput(expected, action)
      if (!result?.ok) throw Error(tr('发送失败，请重试。'))
      update({...(item && {images: undefined}), sent: item ? [...sent, {...item, pending: false}] : sent, delivery: {state: 'sent', at: Date.now()}})
    } catch (error) {
      update({sent, text, delivery: {state: 'error', issue: item && images?.length ? errorText(error) : undefined,
        key: 'keys' in action ? {keys: action.keys, context: keyContext} : undefined}})
    } finally {
      // Cancel overlapping polls and wait for both post-send reads, including
      // after a close/reopen. A failed read keeps controls locked via isError.
      update({refreshing: true})
      await Promise.all([inboxKey, executionKey].map(queryKey => cache.invalidateQueries({queryKey, exact: true})))
      update({refreshing: false})
      sending.current = false
    }
  }
  const {setViewport, pinned, jump} = useFollowOutput()
  const imageBlocked = !!images?.length && waiting
  const attach = images?.length || (!waiting && (t.agent || provider || t.turn))
  function submit() {
    if (imageBlocked) return
    if (images?.length) void send({text: text.trim() || tr('请查看图片'), images})
    else if (text.trim()) void send({text})
  }
  const label = sessionState(state).label
  const statusText = !live || stopped || ended ? tr('已断开') : changed ? tr('状态未知')
    : waiting && label === '状态未知' ? tr('等待确认') : working ? tr('运行中') : tr(label)
  const [spotlight,setSpotlight] = useState<DOMRect>()
  // The parent dialog must enter the browser top layer before its child.
  useEffect(() => { if (origin) setSpotlight(origin) }, [origin])
  const motion = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const pose = working ? 'work' : waiting ? 'listen' : 'idle'
  const address = displayIdentity(t.address).split('/').at(-1)
  const showTerminal = () => setTerminal(true)
  const retry = delivery?.state === 'error' && !delivery.key
  const retryKeys = delivery?.state === 'error' && delivery.key?.context === keyContext && delivery.key.keys
  return <Modal title={tr('会话详情')} close={close} className="mobile-detail mobile-session">
    <header className="mdeck-sheet-header mobile-header">
      <button type="button" className="mobile-back icon-button" aria-label={tr('返回')} onClick={close}><Icon name="left" /></button>
      <div className="mobile-title" data-offline={!connected}>
        {!shell && <AgentPortrait terminal={t} size={44} state={pose} animate={motion && !spotlight} label={tr('查看 {0} 的进度',title)} onActivate={setSpotlight}/>}
        <div className="mdeck-session-head">
          <div className="mdeck-session-top">
            <strong title={title}>{cli && !title.toLowerCase().includes(cli.name.toLowerCase()) && cli.name + ' · '}{title}</strong>
            <span className="mobile-state" data-status={!available || ended ? 'unknown' : waiting ? 'blocked' : working ? 'working' : status}
              title={statusText}>
              {(!available || ended || waiting || status === 'error') && statusText}
            </span>
          </div>
          <code><span className="mdeck-address">{address} · </span><span title={machine}>{machine}</span>{turn != null && ' · #' + turn}
            {working && !!preview?.agent.progress && ' · ' + preview.agent.progress + '%'}</code>
        </div>
      </div>
      <button type="button" className="icon-button" aria-label={tr('详情')} aria-expanded={details} onClick={() => setDetails(!details)}>
        <Icon name="more" />
      </button>
      <button type="button" aria-label={tr('刷新')} className="icon-button" disabled={inbox.query.isFetching || query.isFetching}
        onClick={() => { refresh(); if (live) void query.refetch(); setEnded(false) }}><Icon name="refresh" /></button>
    </header>
    {!shell && spotlight && <AgentSpotlight origin={spotlight} terminal={t} close={() => setSpotlight(undefined)}
      state={pose} animate={motion}>
      <strong>{title}</strong>
      <span className="ui-meta">{machine} · {statusText}{working && !!preview?.agent.progress && ' · ' + preview.agent.progress + '%'}</span>
      <div className="ap-actions">
        <button type="button" onClick={() => {setSpotlight(undefined); setTerminal(false); requestAnimationFrame(() => input.current?.focus())}}>{tr('继续对话')}</button>
        <button type="button" disabled={!available} onClick={() => {setSpotlight(undefined); showTerminal()}}>{tr('查看终端')}</button>
      </div>
      {workspace}
      {preview?.detail && <p>{preview.detail}</p>}
    </AgentSpotlight>}
    {details && <div className="mobile-info">
      <dl>
        <dt>{tr('会话详情')}</dt><dd>{title}</dd>
        <dt>{tr('会话状态')}</dt><dd>{statusText}
          {!!preview?.agent.progress && <code> · {preview.agent.progress}%</code>}
          {turn != null && <code> · {tr('第 {0} 轮', turn)}</code>}
          {exit_code != null && <code> · {tr('退出码 {0}', exit_code)}</code>}
        </dd>
        <dt>{tr('目标机器')}</dt><dd><code>{machine}</code></dd>
        <dt>{tr('终端地址')}</dt><dd><code>{displayIdentity(t.address)}</code></dd>
        <dt>{tr('工作目录')}</dt><dd><code>{t.cwd || '—'}</code></dd>
        <dt>{tr('知识库')}</dt><dd><code>{t.vault || (current_vault ? root : tr('未关联'))}</code></dd>
        <dt>{tr('工作组')}</dt><dd>{(current_vault && group) || <code>{t.group_id ? displayIdentity(t.group_id) : tr('未关联')}</code>}</dd>
      </dl>
    </div>}
    {workspace}
    {shell ? <div className="mobile-pty" ref={thread}>
      {available && snapshot && !locked ? <HerdrScreen inbox={snapshot} autoFocus={false}
        onSubmit={() => { void query.refetch({cancelRefetch:false}); void inbox.query.refetch({cancelRefetch:false}) }}
        draft={shellCommand} dismissDraft={() => update({shellCommand:undefined, delivery:undefined})} /> :
        <div className="mobile-scroll"><p role="status">{notice || tr('正在连接终端…')}</p></div>}
      {shellCommand && delivery?.state === 'error' && <div className="console-receipt" role="alert">
        {tr('未确认送达，请先核对终端再重试。')}
      </div>}
    </div> : <div className="mobile-thread" ref={thread}>
      <div className="mobile-switch">
        <button type="button" aria-pressed={!terminal} onClick={() => setTerminal(false)}>{tr('动态')}</button>
        <button type="button" aria-pressed={terminal} disabled={!available} onClick={showTerminal}>{tr('终端')}</button>
        {space && agents && onSelectRow && <button type="button" className="mobile-handoff-btn" aria-expanded={handoffOpen}
          onClick={() => setHandoffOpen(true)}>{tr('换模型')}</button>}
        {!terminal && waiting && <span>{statusText}</span>}
        {!terminal && preview && <time title={tr('上次刷新')}>{activityTime(preview.observed_ms)}</time>}
      </div>
      {terminal ? available && !ended ? <MobileTerminal session={selected} end={end} /> :
        <div className="mobile-scroll"><p role="status">{notice}</p></div> :
        <div className="mobile-scroll" ref={setViewport} aria-label={tr('动态')} role="log">
          <div>
            {messages.map(message => message.kind === 'activity'
              ? <ConsoleActivity groupBare key={message.id} parts={message.parts} activeId={activeId} terminal={showTerminal} />
              : <div key={message.id} className="mobile-message" data-user={message.kind === 'user'}>
                <div className="console-meta">
                  <span>{message.kind === 'user' ? 'you' : 'agent'}</span>
                  <time>{activityTime(message.at)}</time>
                  {message.kind === 'user' && message.pending && <span>{tr('发送中…')}</span>}
                </div>
                <ConsoleMarkdown text={message.text} />
                {message.kind === 'user' && <ChatImageGallery images={message.images} />}
              </div>)}
            {toolsIssue && <p>{toolsIssue}</p>}
            {!messages.length && !detail && !prompt && !notice && !toolsIssue && <p>{tr('暂无执行记录，切换到「终端」查看实时输出。')}</p>}
            {detail && !changed && <div className="mobile-step"><ConsoleMarkdown text={detail} /></div>}
            {notice && <p role="status">{notice}</p>}
          </div>
        </div>}
      <footer className="mobile-controls">
        {!terminal && latest && <button className="console-latest" type="button" onClick={jump} disabled={pinned} title={tr('回到最新消息')}>
          <span>{displayIdentity(latest)}</span>{activeId && <small>{tr('运行中')}</small>}<Icon name="down" />
        </button>}
        {prompt && <div className="mobile-prompt" key={prompt}>{prompt}</div>}
        {unverified && available && !ended && <div className="mobile-prompt" role="status">{tr('授权请求尚未核实，请刷新后重试。')}</div>}
        <div className="mobile-keys">
          {permission && <>
            <button type="button" key={'y' + keyContext} disabled={locked || !verified} aria-label={tr('允许 (y)')} onClick={() => void send({keys: ['y','enter']})}>{tr('批准')}</button>
            <button type="button" key={'n' + keyContext} disabled={locked || !verified} aria-label={tr('拒绝 (n)')} onClick={() => void send({keys: ['n','enter']})}>{tr('拒绝')}</button>
          </>}
          <div className="console-receipt" role={delivery?.state === 'error' ? 'alert' : 'status'}>
            {delivery?.state === 'sending' && tr('发送中…')}
            {!terminal && delivery?.state === 'sent' && <>{tr('已发送')} <time>{activityTime(delivery.at).slice(0, 5)}</time></>}
            {delivery?.state === 'error' && <span>{delivery.issue || tr('未确认送达，请先核对终端再重试。')}</span>}
            {retry && <button type="button" disabled={inputLocked || (!text.trim() && !images?.length) || imageBlocked} onClick={submit}>{tr('重试')}</button>}
            {retryKeys && <button type="button" disabled={retryKeys[0] === 'ctrl+c' ? locked : inputLocked} onClick={() => void send({keys: retryKeys})}>
              {tr('重试')} {retryKeys[0]}
            </button>}
          </div>
        </div>
        {!terminal && <Composer className="mobile-compose" ref={input} value={text} sendOnEnter={false}
          images={images} onImages={attach ? images => update({images, delivery:undefined}) : undefined}
          pending={delivery?.state === 'sending'} blocked={inputLocked || imageBlocked} disabled={!available || ended}
          tools={camera => <TerminalKeys camera={camera} blocked={inputLocked} locked={locked} send={key => void send({keys: [key]})} />}
          aria-label={tr('发给会话 {0}', displayIdentity(t.address))} sendLabel={tr(retry ? '重试' : '发送')}
          placeholder={available && !ended ? tr('发消息...') : tr('已断开')}
          onEdit={text => update({text, delivery: undefined})} onSend={submit} />}
      </footer>
    </div>}
    {handoffOpen && space && agents && onSelectRow && <Modal title={tr('换模型接力')} close={() => setHandoffOpen(false)} className="mobile-detail mobile-handoff">
      <header className="mdeck-sheet-header mobile-header">
        <button type="button" className="mobile-back" onClick={() => setHandoffOpen(false)}>{tr('返回')}</button>
        <strong>{tr('换模型接力')}</strong>
      </header>
      <SessionHandoff row={current ?? selected} space={space} agents={agents} inbox={inbox}
        pick={() => {}} onSelectRow={nextRow => {setHandoffOpen(false); onSelectRow(nextRow)}}
        variant="sheet" currentProvider={provider} turn={turn} onClose={() => setHandoffOpen(false)}/>
    </Modal>}
  </Modal>
}

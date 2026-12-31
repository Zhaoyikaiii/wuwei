import {useFollowOutput} from './useFollowOutput'
import {Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {useQueryClient} from '@tanstack/react-query'
import {errorText, agentApi, inboxSnapshot, type HerdrTerminal, type PersonalChatAgent} from './api'
import {reviewPermission, type ApprovalRecord} from './permissionPrompt'
import {MobileApprovalHistory} from './MobileApprovalHistory'
import {displayIdentity, isLiveTerminal} from './agentLabels'
import {SessionImages} from './ChatImages'
import {ConsoleMarkdown} from './ConsoleMarkdown'
import {ContextRing, describeContextUsage} from './ContextMeter'
import {useDesk} from './desk'
import {SessionTurnControl, usePausingSession} from './SessionActions'
import {activityTime, bareStatus, buildTimeline, ConsoleActivity, consoleParts} from './HerdrActivity'
import {toolsNotice} from './executionTools'
import {Icon} from './Icon'
import {AgentPortrait, AgentSpotlight} from './shell/AgentPortrait'
import type {ProjectSpace} from './shell/ProjectSessions'
import {SessionChanges} from './shell/SessionChanges'
import {SessionHandoff} from './shell/SessionHandoff'
import {AttachedTerminal} from './shell/SessionInspector'
import {extractRunningTasks, extractSessionPlan, SessionBackgroundTasks, SessionSteps} from './shell/SessionSteps'
import {tr} from './i18n'
import {inboxQueryKey, type useHerdrInbox} from './Inbox'
import type {InboxRow} from './inboxModel'
import {MobileTerminal} from './MobileTerminal'
import {HerdrScreen, ObservedHerdrScreen} from './HerdrScreen'
import {mobileExecutionKey, useExecution} from './PersonalExecution'
import {matchesSession, sessionState} from './PersonalSessions'
import {Modal} from './Search'
import {extractSessionChanges, inlineChangesInsertBefore} from './sessionChanges'
import type {AgentController} from './useAgentCards'
import {useSessionDraft} from './WorkspaceDrafts'
import {isShellSession, terminalAgent} from './workspaceTerminal'
import {buildZedHref, useZedTarget} from './zedLinks'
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
type Sent = {id: string; at: number; text: string; images?: string[]; pending: boolean; sentWhileWorking?: boolean}
type Keys = ['enter' | 'esc' | 'ctrl+c' | 'alt+m'] | ['y' | 'n', 'enter']
type Delivery = {state: 'sending'} | {state: 'sent'; at: number; context?: string} | {state: 'error'; issue?: string; key?: {keys: Keys; context: string}}
export type SessionDraft = {images?: string[]; text: string; shellCommand?: string; sent: Sent[]; approvals?: ApprovalRecord[]; delivery?: Delivery; refreshing?: boolean}
const offlineStates = new Set(['finished', 'removed', 'exited', 'disconnected', 'lost', 'offline'])
const mobileCompanionShells = new Map<string, HerdrTerminal>()
const normMobileDir = (path?: string) => (path || '').replace(/[\\/]+$/, '')
const normMobileHost = (machine?: string) => (!machine || machine === 'local') ? '' : machine

function isKeyboardEditable(el: Element | null, scope: HTMLElement): boolean {
  if (!el || !scope.contains(el)) return false
  let inner: Element | null = el
  while (inner?.shadowRoot?.activeElement) inner = inner.shadowRoot.activeElement
  if (!inner || (inner.tagName !== 'TEXTAREA' && inner.tagName !== 'INPUT')) return false
  return !!el.closest('.mobile-compose, .mobile-pty, .mdeck-shell-pty, .mdeck-term-cmd')
}

export function useKeyboardViewport<T extends HTMLElement = HTMLTextAreaElement>() {
  const input = useRef<T>(null)
  useEffect(() => {
    const viewport = window.visualViewport
    const dialog = input.current?.closest('dialog')
    if (!viewport || !dialog) return
    const coarse = window.matchMedia?.('(pointer: coarse)').matches ?? false
    let baselineHeight = Math.max(window.innerHeight || 0, viewport.height || 0)
    let lastWidth = viewport.width || window.innerWidth || 0
    const timers: number[] = []
    function fit() {
      if (!viewport || !dialog) return
      const width = viewport.width || window.innerWidth || 0
      if (Math.abs(width - lastWidth) > 40) {
        lastWidth = width
        baselineHeight = Math.max(window.innerHeight || 0, viewport.height || 0)
      } else {
        baselineHeight = Math.max(baselineHeight, window.innerHeight || 0, viewport.height || 0)
      }
      const fitViewport = Math.abs((viewport.scale || 1) - 1) < 0.02 && viewport.height > 0
      // Use visualViewport.height directly instead of Math.min(..., window.innerHeight):
      // on Android Chrome Custom Tabs, window.innerHeight can exclude browser chrome and
      // leave a dead strip of dialog backdrop above the soft keyboard.
      const height = fitViewport ? Math.round(viewport.height) : 0
      dialog.style.setProperty('--vv-height', fitViewport ? height + 'px' : '')
      dialog.style.setProperty('--vv-top', fitViewport ? Math.round(viewport.offsetTop) + 'px' : '')
      const typing = isKeyboardEditable(document.activeElement, dialog)
      const shrunk = (window.innerHeight - viewport.height > 110) || (baselineHeight - viewport.height > 110)
      const keyboard = fitViewport && typing && (shrunk || (coarse && height < 640))
      if (keyboard) dialog.dataset.keyboard = 'true'
      else delete dialog.dataset.keyboard
    }
    function onFocusIn() {
      fit()
      timers.push(window.setTimeout(fit, 150), window.setTimeout(fit, 350))
    }
    fit()
    viewport.addEventListener('resize', fit)
    viewport.addEventListener('scroll', fit)
    window.addEventListener('resize', fit)
    dialog.addEventListener('focusin', onFocusIn)
    dialog.addEventListener('focusout', fit)
    return () => {
      for (const timer of timers) window.clearTimeout(timer)
      viewport.removeEventListener('resize', fit)
      viewport.removeEventListener('scroll', fit)
      window.removeEventListener('resize', fit)
      dialog.removeEventListener('focusin', onFocusIn)
      dialog.removeEventListener('focusout', fit)
      dialog.style.removeProperty('--vv-height')
      dialog.style.removeProperty('--vv-top')
      delete dialog.dataset.keyboard
    }
  }, [])
  return input
}

export function MobileSession({origin, session, workspace, space, agents, onSelectRow, selected, current, title, target, machine, group, inbox, connected, refresh, close, startInTerminal}: Props) {
  const {root} = useDesk()
  const [details, setDetails] = useState(false)
  const [contextOpen, setContextOpen] = useState(false)
  const [deliveryOpen, setDeliveryOpen] = useState(false)
  const [handoffOpen, setHandoffOpen] = useState(false)
  const [activeTab, setActiveTab] = useState<'chat' | 'approvals' | 'changes' | 'terminal'>(startInTerminal === true ? 'terminal' : 'chat')
  const [changeIndex, setChangeIndex] = useState(0)
  const [termCmd, setTermCmd] = useState('')
  const [termMode, setTermMode] = useState<'agent' | 'shell'>(() => mobileCompanionShells.has(session) ? 'shell' : 'agent')
  const [companionShell, setCompanionShell] = useState<HerdrTerminal | undefined>(() => mobileCompanionShells.get(session))
  const [spawningShell, setSpawningShell] = useState(false)
  const [shellError, setShellError] = useState('')
  const [launchingAgent, setLaunchingAgent] = useState(startInTerminal === false)
  const [directPty, setDirectPty] = useState(false)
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
      setActiveTab('chat')
      setEnded(false)
    }
    return
  }, [available, foregroundShell, launchingAgent])
  const active = available && !ended && (working || state === 'live')
  const permission = state === 'permission' || kind === 'permission' || t.status === 'permission'
  const {verified, prompt, missing, toolId, input: permissionInput} = reviewPermission(snapshot, available && !ended && permission ? preview : undefined)
  const promptRef = useRef<HTMLDivElement>(null)
  const [promptOverflows, setPromptOverflows] = useState(false)
  useEffect(() => {
    const element = promptRef.current
    if (!element) return
    const measure = () => setPromptOverflows(element.scrollHeight > element.clientHeight)
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    measure()
    return () => observer.disconnect()
  }, [prompt, activeTab])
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
  const sameAsTitle = !!step && [title, t.title, t.name].some(v => v && v.trim() === step.trim())
  const detail = !bareStatus(step) && step !== prompt && !sameAsTitle &&
    !replies?.some(r => r.text.trim() === step?.trim()) &&
    !(serverMessages ?? []).some(m => m.text.trim() === step?.trim()) &&
    !events?.some(e => e.title === step) ? step : ''
  const notice = changed ? tr('终端已变化，请刷新后重试') : inbox.query.isError || query.isError ? tr('刷新失败，以下为上次结果')
    : !live || stopped ? tr('会话已离线，保留历史供查看') : ended ? tr('终端已断开')
    : query.isPending ? tr('正在读取执行状态…') : !preview || preview.events_unavailable ? tr('暂时无法读取执行记录') : ''
  const thread = useKeyboardViewport<HTMLDivElement>()
  const input = useRef<HTMLTextAreaElement>(null)
  const {draft: {sent, text, shellCommand, images, delivery, refreshing, approvals}, update} = useSessionDraft(session)
  const sending = useRef(false)
  const unverified = permission && !verified
  const pausing = usePausingSession(t.address)
  const locked = !available || ended || pausing || !!refreshing || delivery?.state === 'sending'
  const inputLocked = locked || unverified
  const turnControl = preview && available && !ended && !shell
    ? {data: preview, terminal: t, waiting: permission || waiting, unavailable: locked} : undefined
  const messages = useMemo(() => buildTimeline(sent, parts, replies, serverMessages), [sent, parts, replies, serverMessages])
  const hasContent = messages.length > 0 || !!detail || !!prompt
  const toolsIssue = !notice && available && toolsNotice(preview, hasContent)
  const lastUserAt = useMemo(() => {
    let latestAt = 0
    for (const item of messages) if (item.kind === 'user' && item.at > latestAt) latestAt = item.at
    return latestAt
  }, [messages])
  const fileChanges = useMemo(() => extractSessionChanges(tools, t.cwd), [tools, t.cwd])
  const inlineChanges = useMemo(
    () => (lastUserAt ? fileChanges.filter(f => !f.at || f.at >= lastUserAt) : fileChanges),
    [fileChanges, lastUserAt],
  )
  const changesInsertBefore = useMemo(
    () => inlineChangesInsertBefore(messages, inlineChanges),
    [messages, inlineChanges],
  )
  const machineMetrics = agents?.herdr?.machines?.find(m => m.state === 'connected' &&
    (t.machine ? m.name === t.machine : m.local))?.metrics
  const fallbackUsage = live && !ended && machineMetrics?.activity?.details &&
    Date.now() - machineMetrics.sample_ms <= 35000 && machineMetrics.sample_ms >= (selected.created_ms ?? 0)
    ? machineMetrics.activity.usage?.find(u => t.address === (t.machine ? t.machine + '/' : '') + u.terminal) : undefined
  const contextInfo = useMemo(
    () => describeContextUsage(preview?.context, fallbackUsage?.tokens, fallbackUsage?.model),
    [preview?.context, fallbackUsage?.tokens, fallbackUsage?.model],
  )
  const totalAdded = useMemo(() => fileChanges.reduce((sum, f) => sum + f.added, 0), [fileChanges])
  const totalRemoved = useMemo(() => fileChanges.reduce((sum, f) => sum + f.removed, 0), [fileChanges])
  const sessionPlan = useMemo(() => extractSessionPlan(tools), [tools])
  const activeTurnStartMs = useMemo(() => {
    const turnEvent = (events ?? []).find(e => e.kind === 'status' && e.turn === turn)
    const lastUser = [...(serverMessages ?? [])].reverse().find(m => m.role === 'user')
    return Math.max(turnEvent?.at ?? 0, lastUser?.at ?? 0)
  }, [events, serverMessages, turn])
  const runningTasks = useMemo(
    () => extractRunningTasks(tools, active, provider || t.agent || t.program, activeTurnStartMs),
    [tools, active, provider, t.agent, t.program, activeTurnStartMs],
  )
  const serverMachine = agents?.herdr?.machines?.find(m => m.local)
  const zedMachine = t.machine && t.machine !== 'local' ? t.machine : (serverMachine?.name || '')
  const machineOs = agents?.herdr?.machines?.find(m => (t.machine ? m.name === t.machine : m.local))?.os
  const zed = useZedTarget(zedMachine, machineOs, t.cwd)
  const projectZedHref = useMemo(() => t.cwd ? buildZedHref(t.cwd, {target: zed.target}) : '', [t.cwd, zed.target])
  const openVaultNote = useMemo(
    () => space ? (path: string) => space.enter(space.walk.group.id, path) : undefined,
    [space],
  )
  const safeChangeIndex = fileChanges.length ? changeIndex % fileChanges.length : 0
  const activeChange = fileChanges[safeChangeIndex]
  const keyContext = JSON.stringify([snapshot, turn, state, preview?.detail, events?.at(-1), toolId, prompt, permissionInput])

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
      text: action.text.trim() ? action.text : (action.images?.length ? tr('附图 {0} 张', action.images.length) : ''),
      images: action.images?.length ? [...action.images] : undefined,
      id: 'mobile-' + sent.length, at: Date.now(), pending: true, sentWhileWorking: working,
    } : undefined
    update({delivery: {state: 'sending'}, sent: item ? [...sent, item] : sent, text: 'text' in action ? '' : text})
    try {
      const result = await agentApi.sendInboxInput(expected, action)
      if (!result?.ok) throw Error(tr('发送失败，请重试。'))
      const at = Date.now()
      const receipt = decision ? {at, turn, prompt, toolId, input: permissionInput, approved: action.keys[0] === 'y'} : undefined
      update(current => ({...(item && {images: undefined, sent: [...sent, {...item, pending: false}]}),
        ...(receipt && {approvals: [receipt, ...(current.approvals ?? [])].slice(0, 12)}),
        delivery: {state: 'sent', at, context: permission ? keyContext : undefined}}))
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
  const showTerminal = () => setActiveTab('terminal')
  const approvalNotice = unverified && available && !ended && <div
    className={activeTab === 'chat' ? 'mobile-prompt' : 'mdeck-approval-note'} role="status">
    {missing ? tr('没有收到这次审批的内容，请在终端核对。') : tr('授权请求尚未核实，请刷新后重试。')}
    {missing && <button type="button" className="text-button" onClick={() => {
      setTermMode('agent')
      showTerminal()
    }}>{tr('查看终端')}</button>}
  </div>
  const canOpenMobileTerminal = available || (!!agents && connected && !!t.cwd)

  async function openDirectoryShell(forceNew = false) {
    if (!agents) return
    setTermMode('shell')
    setShellError('')
    if (!forceNew) {
      const liveKnown = companionShell && (
        inbox.rows.find(r => r.terminal.address === companionShell.address && isLiveTerminal(r.terminal) && r.exit_code == null)?.terminal ||
        agents.herdr?.terminals?.find(x => x.address === companionShell.address && isLiveTerminal(x))
      )
      if (liveKnown) {
        setCompanionShell(liveKnown)
        mobileCompanionShells.set(session, liveKnown)
        return
      }
      const targetHost = normMobileHost(t.machine)
      const targetDir = normMobileDir(t.cwd)
      const existing = inbox.rows.find(r =>
        r.exit_code == null &&
        r.terminal.address !== t.address &&
        isLiveTerminal(r.terminal) &&
        isShellSession(r.terminal) &&
        normMobileHost(r.terminal.machine) === targetHost &&
        (!targetDir || normMobileDir(r.terminal.cwd) === targetDir),
      )?.terminal
      if (existing) {
        setCompanionShell(existing)
        mobileCompanionShells.set(session, existing)
        return
      }
    }
    if (spawningShell || !connected) return
    setSpawningShell(true)
    try {
      const created = await agents.spawnTerminal({
        machine: t.machine && t.machine !== 'local' ? t.machine : undefined,
        cwd: t.cwd || undefined,
      })
      setCompanionShell(created)
      mobileCompanionShells.set(session, created)
      refresh()
    } catch (e) {
      setShellError(errorText(e))
    } finally {
      setSpawningShell(false)
    }
  }
  const activeDeliveryUsers = working && available && !ended
    ? messages.filter((item): item is Extract<(typeof messages)[number], {kind: 'user'}> =>
        item.kind === 'user' && !item.pending && (item.delivery === 'queued' || item.delivery === 'steered'))
    : []
  const queuedUsers = activeDeliveryUsers.filter(item => item.delivery === 'queued')
  const steeredUsers = activeDeliveryUsers.filter(item => item.delivery === 'steered')
  const deliveryList = queuedUsers.length > 0 ? queuedUsers : steeredUsers
  const showDeliveryList = deliveryOpen && deliveryList.length > 0
  const providerName = (provider || t.agent || t.program || '').toLowerCase()
  const canImmediateSteer = providerName.includes('agy') && queuedUsers.length > 0 && available && !ended && !permission
  const deliveryPreview = deliveryList.at(-1)?.text.replace(/\s+/g, ' ').trim() || ''
  const retry = delivery?.state === 'error' && !delivery.key
  const retryKeys = delivery?.state === 'error' && delivery.key?.context === keyContext && delivery.key.keys
  return <Modal title={tr('会话详情')} close={close} className="mobile-detail mobile-session">
    <header className="mdeck-sheet-header mobile-header">
      <button type="button" className="mobile-back icon-button" aria-label={tr('返回')} onClick={close}><Icon name="left" /></button>
      <div className="mobile-title" data-offline={!connected}>
        {!shell && <AgentPortrait terminal={t} size={22} state={pose} animate={motion && !spotlight} label={tr('查看 {0} 的进度',title)} onActivate={setSpotlight}/>}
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
      {!shell && activeTab === 'changes' && fileChanges.length > 0 ? <span className="mdeck-head-diff ui-meta">
        {totalAdded > 0 && <span className="mdeck-diff-add">+{totalAdded}</span>}
        {totalRemoved > 0 && <span className="mdeck-diff-del">-{totalRemoved}</span>}
      </span> : !shell && permission ? <span className="mdeck-head-pending ui-meta">1 {tr('待批准')}</span>
      : !shell && contextInfo ? <button type="button" className="mdeck-ctx-btn ui-meta"
        aria-expanded={contextOpen} aria-label={contextInfo.ariaLabel} title={contextInfo.detailLabel}
        onClick={() => setContextOpen(v => !v)}>
        <ContextRing pct={contextInfo.pct} tone={contextInfo.tone} size={16}/>
        <span>{contextInfo.shortLabel}</span>
      </button> : null}
      <button type="button" className="icon-button" aria-label={tr('详情')} aria-expanded={details} onClick={() => setDetails(!details)}>
        <Icon name="more" />
      </button>
      <button type="button" aria-label={tr('刷新')} className="icon-button" disabled={inbox.query.isFetching || query.isFetching}
        onClick={() => { refresh(); if (live) void query.refetch(); setEnded(false) }}><Icon name="refresh" /></button>
    </header>
    {!shell && contextOpen && contextInfo && <div className="mdeck-ctx-bar ui-meta" role="status">
      <ContextRing pct={contextInfo.pct} tone={contextInfo.tone} size={15}/>
      <span className="mdeck-ctx-summary">
        {tr('上下文')} · {contextInfo.pairLabel}{contextInfo.pct != null ? ` (${contextInfo.pct}%)` : ''}
        {contextInfo.remainingLabel ? ` · ${tr('剩余 {0}', contextInfo.remainingLabel)}` : ''}
      </span>
      {contextInfo.model && <code className="mdeck-ctx-model">{contextInfo.model}</code>}
    </div>}
    {!shell && spotlight && <AgentSpotlight origin={spotlight} terminal={t} close={() => setSpotlight(undefined)}
      state={pose} animate={motion}>
      <strong>{title}</strong>
      <span className="ui-meta">{machine} · {statusText}{working && !!preview?.agent.progress && ' · ' + preview.agent.progress + '%'}</span>
      <div className="ap-actions">
        <button type="button" onClick={() => {setSpotlight(undefined); setActiveTab('chat'); requestAnimationFrame(() => input.current?.focus())}}>{tr('继续对话')}</button>
        <button type="button" disabled={!available} onClick={() => {setSpotlight(undefined); showTerminal()}}>{tr('查看终端')}</button>
        {space && agents && onSelectRow && <button type="button" onClick={() => {setSpotlight(undefined); setHandoffOpen(true)}}>{tr('换模型')}</button>}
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
        {contextInfo && <><dt>{tr('上下文')}</dt><dd>
          <code>{contextInfo.pairLabel}{contextInfo.pct != null ? ` (${contextInfo.pct}%)` : ''}</code>
          {contextInfo.remainingLabel && <code> · {tr('剩余 {0}', contextInfo.remainingLabel)}</code>}
          {contextInfo.model && <code> · {contextInfo.model}</code>}
        </dd></>}
        <dt>{tr('目标机器')}</dt><dd><code>{machine}</code></dd>
        <dt>{tr('终端地址')}</dt><dd><code>{displayIdentity(t.address)}</code></dd>
        <dt>{tr('工作目录')}</dt><dd><code>{t.cwd || '—'}</code></dd>
        <dt>{tr('知识库')}</dt><dd><code>{t.vault || (current_vault ? root : tr('未关联'))}</code></dd>
        <dt>{tr('工作组')}</dt><dd>{(current_vault && group) || <code>{t.group_id ? displayIdentity(t.group_id) : tr('未关联')}</code>}</dd>
      </dl>
      {space && agents && onSelectRow && <div className="mdeck-info-actions">
        <button type="button" className="mobile-handoff-btn" aria-expanded={handoffOpen}
          onClick={() => {setDetails(false); setHandoffOpen(true)}}>{tr('换模型')}</button>
      </div>}
    </div>}
    {workspace}
    {shell ? <div className="mobile-pty" ref={thread}>
      {available && snapshot && !locked ? (directPty ? <HerdrScreen inbox={snapshot} autoFocus
        onSubmit={() => { void query.refetch({cancelRefetch:false}); void inbox.query.refetch({cancelRefetch:false}) }}
        onSwitchSync={() => setDirectPty(false)}
        draft={shellCommand} dismissDraft={() => update({shellCommand:undefined, delivery:undefined})} />
        : <ObservedHerdrScreen session={current ?? selected} snapshot={snapshot}
          onSubmit={() => { void query.refetch({cancelRefetch:false}); void inbox.query.refetch({cancelRefetch:false}) }}
          onSwitchDirect={() => setDirectPty(true)}
          draft={shellCommand} dismissDraft={() => update({shellCommand:undefined, delivery:undefined})} />) :
        <div className="mobile-scroll"><p role="status">{notice || tr('正在连接终端…')}</p></div>}
      {shellCommand && delivery?.state === 'error' && <div className="console-receipt" role="alert">
        {tr('未确认送达，请先核对终端再重试。')}
      </div>}
    </div> : <div className="mobile-thread" ref={thread} data-tab={activeTab}>
      {activeTab === 'terminal' ? ((available && !ended) || termMode === 'shell' ? <div className="mdeck-term-stage">
        <div className="mdeck-term-card">
          <div className="mdeck-term-head ui-meta">
            <span className="mdeck-term-host">{termMode === 'shell' ? (t.cwd ? (normMobileDir(t.cwd).split(/[\\/]/).pop() || t.cwd) : 'shell') : (cli?.name || provider || 'shell')} · {machine}</span>
            {agents && <div className="mdeck-term-actions">
              <button type="button" data-active={termMode === 'agent' || undefined} disabled={!available || ended}
                onClick={() => setTermMode('agent')}>{tr('Agent 终端')}</button>
              <button type="button" data-active={termMode === 'shell' || undefined} disabled={!connected}
                onClick={() => void openDirectoryShell(false)}>{tr('目录终端')}</button>
              {termMode === 'shell' && <button type="button" disabled={spawningShell || !connected}
                onClick={() => void openDirectoryShell(true)}>{tr('新建')}</button>}
            </div>}
          </div>
          {termMode === 'shell' ? (
            spawningShell ? <div className="mobile-scroll"><p role="status">{tr('正在打开目录终端…')}</p></div>
            : shellError ? <div className="mobile-scroll"><p role="alert">{shellError}</p></div>
            : companionShell ? <div className="mdeck-shell-pty">
              <AttachedTerminal key={companionShell.address} terminal={companionShell} root={root} fallbackGroupId={space?.walk.group.id} autoFocus={false} />
            </div>
            : <div className="mobile-scroll"><p role="status">{tr('正在打开目录终端…')}</p></div>
          ) : <>
            <MobileTerminal session={selected} end={end} />
            <form className="mdeck-term-cmd" onSubmit={e => {
              e.preventDefault()
              const cmd = termCmd.trim()
              if (!cmd || inputLocked) return
              setTermCmd('')
              void send({text: cmd})
            }}>
              <input type="text" className="ui-meta" value={termCmd} disabled={inputLocked}
                spellCheck={false} autoCapitalize="off" autoCorrect="off"
                aria-label={tr('输入命令')} placeholder={tr('输入命令')}
                onChange={e => setTermCmd(e.target.value)}/>
              <button type="submit" disabled={inputLocked || !termCmd.trim()}>{tr('发送')}</button>
            </form>
          </>}
        </div>
      </div> : <div className="mobile-scroll"><p role="status">{notice}</p></div>)
      : activeTab === 'approvals' ? <div className="mobile-scroll mdeck-approvals-view">
        {permission || prompt ? <section className="mdeck-approval-card" aria-label={tr('待处理')}>
          <div className="mdeck-approval-head">
            <i className="mdeck-phase-glyph" data-phase="attention" aria-hidden="true"/>
            <strong>{tr('需要授权')}</strong>
            <code className="ui-meta">{machine}</code>
            {permission && turnControl && <SessionTurnControl {...turnControl} />}
          </div>
          {prompt && <pre className="mdeck-approval-code"><code>{prompt}</code></pre>}
          {permissionInput && <div className="mdeck-approval-input">
            {tr('工具参数')}<pre className="mdeck-approval-code"><code>{permissionInput}</code></pre>
          </div>}
          {approvalNotice}
          {!available && notice && <p role="status">{notice}</p>}
          <div className="mdeck-approval-actions">
            <button type="button" className="mdeck-approval-deny" key={'na' + keyContext} disabled={locked || !verified}
              aria-label={tr('拒绝 (n)')} onClick={() => void send({keys: ['n', 'enter']})}>{tr('拒绝')}</button>
            <button type="button" className="mdeck-approval-allow" key={'ya' + keyContext} disabled={locked || !verified}
              aria-label={tr('允许 (y)')} onClick={() => void send({keys: ['y', 'enter']})}>{tr('允许一次')}</button>
          </div>
        </section> : <p className="mdeck-empty-tab" role="status">{notice || tr('当前没有待批准项')}
          {available && !ended && <button type="button" className="text-button"
            onClick={() => { setTermMode('agent'); showTerminal() }}>{tr('查看终端')}</button>}
        </p>}
        <MobileApprovalHistory data={preview} sent={approvals} current={prompt}/>
      </div>
      : activeTab === 'changes' ? <div className="mobile-scroll mdeck-changes-view">
        {activeChange ? <section className="mdeck-diff-card" aria-label={tr('变更文件')}>
          <header className="mdeck-diff-bar">
            <div className="mdeck-diff-file">
              <code className="ui-meta" title={activeChange.path}>{activeChange.displayPath}</code>
              <span className="ui-meta">{safeChangeIndex + 1} / {fileChanges.length}</span>
              {(activeChange.added > 0 || activeChange.removed > 0) && (
                <span className="mdeck-head-diff ui-meta">
                  {activeChange.added > 0 && <span className="mdeck-diff-add">+{activeChange.added}</span>}
                  {activeChange.removed > 0 && <span className="mdeck-diff-del">-{activeChange.removed}</span>}
                </span>
              )}
            </div>
            <div className="mdeck-diff-actions">
              {buildZedHref(activeChange.path, {target: zed.target}) && <a
                href={buildZedHref(activeChange.path, {target: zed.target})}
                className="si-source-link si-zed-icon-link"
                aria-label={tr('在 Zed 打开')} title={tr('在 Zed 打开') + ' · ' + activeChange.path}>
                <Icon name="zed"/>
              </a>}
              {fileChanges.length > 1 && <button type="button" className="mdeck-diff-next"
                onClick={() => setChangeIndex(i => (i + 1) % fileChanges.length)}>{tr('下个文件')}</button>}
            </div>
          </header>
          <SessionChanges mode="single" changes={[activeChange]} vaultRoot={root} cwd={t.cwd}
            zedTarget={zed.target} projectHref={projectZedHref} onOpenNote={openVaultNote}/>
        </section> : <p className="mdeck-empty-tab" role="status">{tr('暂无文件变更')}</p>}
      </div>
      : <div className="mobile-scroll" ref={setViewport} aria-label={tr('对话')} role="log">
          <div>
            {messages.map((message, index) => <Fragment key={message.id}>
              {changesInsertBefore === index && inlineChanges.length > 0 && <SessionChanges mode="inline" changes={inlineChanges}
                vaultRoot={root} cwd={t.cwd} zedTarget={zed.target} projectHref={projectZedHref}
                onOpenNote={openVaultNote} onOpenSplit={() => setActiveTab('changes')}/>}
              {message.kind === 'activity'
                ? <ConsoleActivity groupBare parts={message.parts} activeId={activeId} terminal={showTerminal} />
                : <div className="mobile-message" data-user={message.kind === 'user'}>
                  <div className="console-meta">
                    <span>{message.kind === 'user' ? 'you' : 'agent'}</span>
                    <time>{activityTime(message.at)}</time>
                    {message.kind === 'user' && (message.pending
                      ? <span>{tr('发送中…')}</span>
                      : working && message.delivery === 'queued'
                        ? <span className="mdeck-delivery-tag" data-delivery="queued">{tr('排队中')} · Queue</span>
                        : working && message.delivery === 'steered'
                          ? <span className="mdeck-delivery-tag" data-delivery="steered">{tr('已切入')} · Steer</span>
                          : null)}
                  </div>
                  <ConsoleMarkdown text={message.text} vaultRoot={root} cwd={t.cwd} zedTarget={zed.target} onOpenNote={openVaultNote} />
                  {message.kind === 'user' && <SessionImages message={message} session={preview}/>}
                </div>}
            </Fragment>)}
            {changesInsertBefore === messages.length && inlineChanges.length > 0 && <SessionChanges mode="inline" changes={inlineChanges}
              vaultRoot={root} cwd={t.cwd} zedTarget={zed.target} projectHref={projectZedHref}
              onOpenNote={openVaultNote} onOpenSplit={() => setActiveTab('changes')}/>}
            {toolsIssue && hasContent && <p role="status">{toolsIssue}</p>}
            {!hasContent && !notice && <div className="mdeck-empty-chat" role="status">
              <p>{toolsIssue || tr('暂无对话记录，可直接发消息开始，或切换到终端查看当前画面。')}</p>
              {canOpenMobileTerminal && <button type="button" className="text-button" onClick={showTerminal}>{tr('打开终端')}</button>}
            </div>}
            {detail && !changed && (!serverMessages?.length || waiting) && <div className="mobile-step"><ConsoleMarkdown text={detail} vaultRoot={root} cwd={t.cwd} zedTarget={zed.target} onOpenNote={openVaultNote} /></div>}
            {notice && <p role="status">{notice}</p>}
            {sessionPlan && <SessionSteps plan={sessionPlan} live={working}/>}
            {runningTasks.length > 0 && <SessionBackgroundTasks tasks={runningTasks} onInspect={available ? showTerminal : undefined}/>}
          </div>
        </div>}

      <footer className="mobile-controls">
        {activeTab === 'chat' && latest && <button className="console-latest" type="button" onClick={jump} disabled={pinned} title={tr('回到最新消息')}>
          <span>{displayIdentity(latest)}</span>{activeId && <small>{tr('运行中')}</small>}<Icon name="down" />
        </button>}
        {activeTab === 'chat' && prompt && <div className="mobile-prompt" ref={promptRef} key={prompt}>{prompt}</div>}
        {activeTab === 'chat' && approvalNotice}
        <div className="mobile-keys">
          {activeTab === 'chat' && permission && <>
            {prompt && (promptOverflows || permissionInput) && <button type="button" className="mdeck-key-details text-button"
              onClick={() => setActiveTab('approvals')}>{tr('查看全文')}</button>}
            <button type="button" key={'y' + keyContext} className="mdeck-key-allow" disabled={locked || !verified} aria-label={tr('允许 (y)')} onClick={() => void send({keys: ['y','enter']})}>{tr('批准')}</button>
            <button type="button" key={'n' + keyContext} className="mdeck-key-deny" disabled={locked || !verified} aria-label={tr('拒绝 (n)')} onClick={() => void send({keys: ['n','enter']})}>{tr('拒绝')}</button>
          </>}
          <div className="console-receipt" role={delivery?.state === 'error' ? 'alert' : 'status'}>
            {delivery?.state === 'sending' && tr('发送中…')}
            {activeTab === 'chat' && delivery?.state === 'sent' && (!permission || (verified && !promptOverflows && delivery.context === keyContext)) &&
              <>{tr('已发送')} <time>{activityTime(delivery.at).slice(0, 5)}</time></>}
            {delivery?.state === 'error' && <span>{delivery.issue || tr('未确认送达，请先核对终端再重试。')}</span>}
            {retry && <button type="button" disabled={inputLocked || (!text.trim() && !images?.length) || imageBlocked} onClick={submit}>{tr('重试')}</button>}
            {retryKeys && <button type="button" disabled={retryKeys[0] === 'ctrl+c' ? locked : inputLocked} onClick={() => void send({keys: retryKeys})}>
              {tr('重试')} {retryKeys[0]}
            </button>}
          </div>
        </div>
        {activeTab === 'chat' && working && available && !ended && !permission && (
          queuedUsers.length > 0 ? <div className="mdeck-delivery-strip" data-delivery="queued" role="status">
            <div className="mdeck-delivery-head">
              <button type="button" className="mdeck-delivery-toggle" aria-expanded={showDeliveryList}
                onClick={() => setDeliveryOpen(v => !v)}>
                <span className="mdeck-delivery-label ui-meta">
                  {queuedUsers.length > 1 ? tr('排队中 ({0})', queuedUsers.length) : tr('排队中')} · Queue
                </span>
                {!showDeliveryList && <span className="mdeck-delivery-text">{deliveryPreview}</span>}
                <span className="mdeck-delivery-caret ui-meta" aria-hidden="true">{showDeliveryList ? '▾' : '▸'}</span>
              </button>
              {canImmediateSteer && <button type="button" className="mdeck-delivery-action ui-meta" disabled={locked}
                onClick={() => void send({keys: ['alt+m']})}>
                {tr('立即切入')}
              </button>}
            </div>
            {showDeliveryList && <ol className="mdeck-delivery-list">
              {queuedUsers.map((item, idx) => <li key={item.id} className="mdeck-delivery-item">
                <span className="mdeck-delivery-item-meta ui-meta">#{idx + 1} · {activityTime(item.at).slice(0, 5)}</span>
                <div className="mdeck-delivery-item-text">{item.text}</div>
                <SessionImages message={item} session={preview}/>
              </li>)}
            </ol>}
          </div> : steeredUsers.length > 0 ? <div className="mdeck-delivery-strip" data-delivery="steered" role="status">
            <div className="mdeck-delivery-head">
              <button type="button" className="mdeck-delivery-toggle" aria-expanded={showDeliveryList}
                onClick={() => setDeliveryOpen(v => !v)}>
                <span className="mdeck-delivery-label ui-meta">{tr('已切入')} · Steer</span>
                {!showDeliveryList && <span className="mdeck-delivery-text">{deliveryPreview}</span>}
                <span className="mdeck-delivery-caret ui-meta" aria-hidden="true">{showDeliveryList ? '▾' : '▸'}</span>
              </button>
            </div>
            {showDeliveryList && <ol className="mdeck-delivery-list">
              {steeredUsers.map((item, idx) => <li key={item.id} className="mdeck-delivery-item">
                <span className="mdeck-delivery-item-meta ui-meta">#{idx + 1} · {activityTime(item.at).slice(0, 5)}</span>
                <div className="mdeck-delivery-item-text">{item.text}</div>
                <SessionImages message={item} session={preview}/>
              </li>)}
            </ol>}
          </div> : text.trim().length > 0 ? <div className="mdeck-delivery-strip" data-delivery="hint" role="status">
            <span className="mdeck-delivery-label ui-meta">
              {providerName.includes('codex') ? tr('运行中 · 发送后将切入当前轮 (Steer)') : tr('运行中 · 发送后将进入队列 (Queue)')}
            </span>
          </div> : null
        )}
        {activeTab === 'chat' && <Composer className="mobile-compose" ref={input} value={text} sendOnEnter={false}
          images={images} onImages={attach ? images => update({images, delivery:undefined}) : undefined}
          pending={delivery?.state === 'sending'} blocked={inputLocked || imageBlocked} disabled={!available || ended}
          turnControl={turnControl && (toolbar => <SessionTurnControl {...turnControl} toolbar={toolbar} />)}
          tools={(camera, turn) => <TerminalKeys camera={camera} turn={turn}
            extra={space && agents && onSelectRow ? [{label: tr('换模型接力'), meta: provider || undefined, run: () => setHandoffOpen(true)}] : []}
            blocked={inputLocked} locked={locked} send={key => void send({keys: [key]})} />}
          aria-label={tr('发给会话 {0}', displayIdentity(t.address))} sendLabel={tr(retry ? '重试' : '发送')}
          placeholder={available && !ended ? tr('发消息...') : tr('已断开')}
          onEdit={text => update({text, delivery: undefined})} onSend={submit} />}
      </footer>

      <nav className="mobile-switch mdeck-bottom-tabs" aria-label={tr('会话视图')} onKeyDown={event => {
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
        const target = (event.target as Element)?.closest<HTMLButtonElement>('button')
        const index = target ? buttons.indexOf(target) : -1
        const next = {ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: buttons.length - 1}[event.key]
        if (index < 0 || next === undefined) return
        event.preventDefault()
        buttons[(next + buttons.length) % buttons.length].focus()
      }}>
        <button type="button" data-tab="chat" aria-label={tr('对话')} title={tr('对话')}
          aria-pressed={activeTab === 'chat'} onClick={() => setActiveTab('chat')}>
          <Icon name="message" />
        </button>
        <button type="button" data-tab="approvals" aria-label={tr('待处理')} title={tr('待处理')}
          aria-pressed={activeTab === 'approvals'} onClick={() => setActiveTab('approvals')}>
          <Icon name="flag" />
          {permission && <b className="mdeck-tab-pill mdeck-tab-count ui-meta">1</b>}
        </button>
        <button type="button" data-tab="changes" aria-label={tr('变更')} title={tr('变更')}
          aria-pressed={activeTab === 'changes'} onClick={() => setActiveTab('changes')}>
          <Icon name="fileDiff" />
          {fileChanges.length > 0 && <b className="mdeck-tab-count ui-meta">{fileChanges.length}</b>}
        </button>
        <button type="button" data-tab="terminal" aria-label={tr('终端')} title={tr('终端')}
          aria-pressed={activeTab === 'terminal'} disabled={!canOpenMobileTerminal} onClick={() => {
            if ((!available || ended) && agents) void openDirectoryShell(false)
            showTerminal()
          }}>
          <Icon name="terminal" />
        </button>
      </nav>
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

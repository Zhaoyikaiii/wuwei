import {Fragment, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode} from 'react'
import {useQuery} from '@tanstack/react-query'
import {agentApi, errorText, inboxSnapshot, permissionSnapshot, readStorage, readVaultNote, type HerdrTerminal} from '../api'
import {displayIdentity, isLiveTerminal, terminalName} from '../agentLabels'
import {ChatImageGallery} from '../ChatImages'
import {ConsoleMarkdown} from '../ConsoleMarkdown'
import {ContextRing, describeContextUsage, type ContextMeterInfo} from '../ContextMeter'
import {activityTime, bareStatus, buildTimeline, ConsoleActivity, consoleParts, toolsNotice} from '../HerdrActivity'
import {HerdrScreen} from '../HerdrScreen'
import {Icon} from '../Icon'
import {sessionOffline, useBotMachine} from '../machineBot'
import {tr} from '../i18n.ts'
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
import {SessionChanges} from './SessionChanges'
import {
  applyCliCommand,
  buildCliCommandEntries,
  detectCliTrigger,
  normalizeCliProvider,
  SessionCommandMenu,
  type CliCommandEntry,
} from './SessionCommands'
import {SessionHandoff} from './SessionHandoff'
import {extractRunningTasks, extractSessionPlan, SessionBackgroundTasks, SessionSteps} from './SessionSteps'
import {rankPeerSessions} from './sessionHandoffModel'
import {extractSessionChanges, inlineChangesInsertBefore} from '../sessionChanges'
import {SessionWorkspace} from './SessionWorkspace'
import type {ProjectSpace} from './ProjectSessions'
import {useSessionDraft} from '../WorkspaceDrafts'
import {Composer, TerminalKeys, DecisionInbox, DropdownMenu, IconButton, PathLabel} from '../ui'
import {useFollowOutput} from '../useFollowOutput'
import {isShellSession} from '../workspaceTerminal'
import {buildZedHref, useZedTarget, type ZedHostConfig, type ZedTarget} from '../zedLinks'

const companionShells = new Map<string, HerdrTerminal>()
const normDir = (path?: string) => (path || '').replace(/[\\/]+$/, '')
const normHost = (machine?: string) => (!machine || machine === 'local') ? '' : machine

function findMatchingShell(
  current: {address: string; machine?: string; cwd?: string},
  rows?: InboxRow[],
  terminals?: HerdrTerminal[],
): HerdrTerminal | undefined {
  const targetHost = normHost(current.machine)
  const targetDir = normDir(current.cwd)
  const matches = (term: HerdrTerminal) =>
    term.address !== current.address &&
    isLiveTerminal(term) &&
    isShellSession(term) &&
    normHost(term.machine) === targetHost &&
    (!targetDir || normDir(term.cwd) === targetDir)
  for (const row of rows ?? []) {
    if (row.exit_code == null && matches(row.terminal)) return row.terminal
  }
  return terminals?.find(matches)
}

type SplitTab = 'none' | 'terminal' | 'changes' | 'context' | 'compare' | 'handoff'

const SHELL_NAMES = /^(terminal|shell|zsh|bash|sh|fish|pwsh|powershell|cmd|nu|nushell)$/i
const AGENT_CLI_RE = /^(codex|claude|claude-code|agy|antigravity(?:-cli)?|gemini|cursor(?:-agent)?|aider|opencode|copilot)$/i

function isAgentCliName(value?: string): boolean {
  const clean = (value || '').trim().replace(/^.*[\\/]/, '').replace(/\.exe$/i, '')
  return !!clean && AGENT_CLI_RE.test(clean)
}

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
  const [splitTab, setSplitTab] = useState<SplitTab>(
    initialDrawer ?? (initialTab === 'terminal' ? 'terminal' : 'none'),
  )
  const [comparePeerKey, setComparePeerKey] = useState<string>()
  const [tracesCollapsed, setTracesCollapsed] = useState(false)
  const [deliveryOpen, setDeliveryOpen] = useState(false)
  const [termMode, setTermMode] = useState<'agent' | 'shell'>(() => companionShells.has(sessionKey) ? 'shell' : 'agent')
  const [companionShell, setCompanionShell] = useState<HerdrTerminal | undefined>(() => companionShells.get(sessionKey))
  const [spawningShell, setSpawningShell] = useState(false)
  const [shellError, setShellError] = useState('')
  const [cmdPicker, setCmdPicker] = useState<'slash' | 'skill' | null>(null)
  const [cmdDismissed, setCmdDismissed] = useState(false)
  const [cmdIndex, setCmdIndex] = useState(0)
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
  const serverMachine = agents.herdr?.machines?.find(m => m.local)
  const localMachineMismatch = !!result?.agent.machine && (!t.machine || t.machine === 'local') &&
    result.agent.id.includes('/') &&
    ![serverMachine?.name, serverMachine?.host, 'local']
      .filter((n): n is string => !!n)
      .some(n => n.toLowerCase() === result.agent.machine!.toLowerCase())
  const mismatch = !!result && ((result.pid != null && t.pid != null && result.pid !== t.pid)
    || (result.created_ms != null && row.created_ms != null && result.created_ms !== row.created_ms)
    || (result.agent.created_ms != null && row.created_ms != null && result.agent.created_ms !== row.created_ms)
    || !!(t.machine && t.machine !== 'local' && result.agent.machine && result.agent.machine !== t.machine)
    || localMachineMismatch)
  const rawData = mismatch ? undefined : result
  // Hold the last verified tools/messages for this exact process incarnation across brief transient reader hiccups.
  const [cachedTools, setCachedTools] = useState<{key: string; data: NonNullable<typeof rawData>; misses: number}>()
  const incarnationKey = `${sessionKey}|${rawData?.pid ?? t.pid ?? ''}|${rawData?.created_ms ?? row.created_ms ?? ''}`
  useEffect(() => {
    if (!rawData) return
    const transient = rawData.tools_issue === 'unidentified' || rawData.tools_issue === 'reader'
    if (!rawData.tools_issue && (rawData.tools?.length || rawData.messages?.length)) {
      setCachedTools({key: incarnationKey, data: rawData, misses: 0})
    } else if (transient) {
      setCachedTools(cur => (cur && cur.key === incarnationKey ? {...cur, misses: cur.misses + 1} : undefined))
    } else {
      setCachedTools(undefined)
    }
  }, [rawData, incarnationKey])
  const data = useMemo(() => {
    if (!rawData) return undefined
    const transient = rawData.tools_issue === 'unidentified' || rawData.tools_issue === 'reader'
    if (transient && !rawData.tools?.length && cachedTools && cachedTools.key === incarnationKey && cachedTools.misses < 3) {
      return {
        ...rawData,
        tools: cachedTools.data.tools,
        messages: rawData.messages?.length ? rawData.messages : cachedTools.data.messages,
        replies: rawData.replies?.length ? rawData.replies : cachedTools.data.replies,
        context: rawData.context ?? cachedTools.data.context,
        tools_issue: undefined,
      }
    }
    return rawData
  }, [rawData, cachedTools, incarnationKey])
  const snapshot = useMemo(() => (live && !offline && !ended && !mismatch ? inboxSnapshot(row) : undefined),
    [live, offline, ended, mismatch, row])
  const isShellProgram = !!(t.program && SHELL_NAMES.test(t.program.trim().replace(/^.*[\\/]/, '').replace(/\.exe$/i, '')))
  const detectedAgentProvider = isAgentCliName(data?.agent.provider) ? data!.agent.provider : ''
  const terminalAgent = t.agent && !SHELL_NAMES.test(t.agent.trim()) ? t.agent : ''
  const isAgentSession = !live || !!detectedAgentProvider || !!terminalAgent ||
    isAgentCliName(t.program) || !!t.turn || (data?.turn ?? 0) > 0 ||
    !!row.message || sent.length > 0 || (!isShellProgram && row.status === 'working') ||
    (data?.tools?.length ?? 0) > 0 || (data?.messages?.length ?? 0) > 0
  const badge = sessionBadge(row)
  const title = terminalName(t)
  const machineLabel = t.machine && t.machine !== 'local' ? t.machine : tr('本机')
  const canAttach = live && !mismatch && !offline && !ended && row.current_vault && !!t.group_id
  const canShowTerminal = !mismatch && live && !ended && !offline
  const canOpenTerminal = canShowTerminal || (!offline && !!t.cwd)
  const cwdShort = t.cwd ? (normDir(t.cwd).split(/[\\/]/).pop() || t.cwd) : ''

  async function openDirectoryShell(forceNew = false) {
    setTermMode('shell')
    setShellError('')
    if (!forceNew) {
      const liveKnown = companionShell && (
        inbox?.rows.find(r => r.terminal.address === companionShell.address && isLiveTerminal(r.terminal) && r.exit_code == null)?.terminal ||
        agents.herdr?.terminals?.find(x => x.address === companionShell.address && isLiveTerminal(x))
      )
      if (liveKnown) {
        setCompanionShell(liveKnown)
        companionShells.set(sessionKey, liveKnown)
        return
      }
      const existing = findMatchingShell(t, inbox?.rows, agents.herdr?.terminals)
      if (existing) {
        setCompanionShell(existing)
        companionShells.set(sessionKey, existing)
        return
      }
    }
    if (spawningShell || offline) return
    setSpawningShell(true)
    try {
      const created = await agents.spawnTerminal({
        machine: t.machine && t.machine !== 'local' ? t.machine : undefined,
        cwd: t.cwd || undefined,
      })
      setCompanionShell(created)
      companionShells.set(sessionKey, created)
      onRefresh()
    } catch (e) {
      setShellError(errorText(e))
    } finally {
      setSpawningShell(false)
    }
  }

  const state = data?.agent.state || row.kind || t.status || row.status
  const running = badge.live && !mismatch && !offline && !ended && (!workflow || workflow.running) &&
    (!data || data.agent.state === 'working' || data.agent.state === 'running')
  const working = live && !ended && (state === 'working' || state === 'running' || state === 'pending')
  const waiting = live && !ended && state !== 'auth' && state !== 'needs_login' &&
    (sessionState(state).tone === 'blocked' || state === 'waiting' || state === 'attention')
  const permission = !!snapshot && !workflow?.approval && (row.kind === 'permission' || t.status === 'permission')
  const verified = permissionSnapshot(snapshot, data)
  const pendingToolPrompt = useMemo(() => {
    if (!permission) return ''
    const started = [...(data?.tools ?? [])].reverse().find(call => call.state === 'started')
    if (!started) return ''
    return [started.name, started.summary || started.args || ''].filter(Boolean).join(' · ').slice(0, 240)
  }, [permission, data?.tools])
  const prompt = permission ? (row.message || data?.detail || pendingToolPrompt || '') : ''

  const showActiveCalls = live && !ended && !offline && !exec.isError && (working || state === 'live')
  const assistantTexts = useMemo(() => {
    const list: string[] = []
    for (const r of data?.replies ?? []) {
      if (r.text.trim()) list.push(r.text.trim())
    }
    for (const m of data?.messages ?? []) {
      if (m.role === 'assistant' && m.text.trim()) list.push(m.text.trim())
    }
    return list
  }, [data?.replies, data?.messages])

  const {parts, activeId, statusSummaries} = useMemo(() => {
    const plain = (s: string) => s.replace(/[`*_~#>]+/g, '').replace(/\s+/g, ' ').trim()
    const knownReplies = assistantTexts.map(plain)
    const matchesReply = (title: string) => {
      const norm = plain(title)
      if (!norm) return false
      return knownReplies.some(text => text === norm || text.startsWith(norm.slice(0, Math.min(norm.length, 28))))
    }
    const promptTrim = prompt.trim()
    const promoted: {at: number; text: string; summary: true}[] = []
    const rows = (data?.events ?? []).filter(e => {
      if (e.kind !== 'status' || !e.title) return true
      const trimmed = e.title.trim()
      if ((promptTrim && trimmed === promptTrim) || matchesReply(trimmed)) return false
      if (!assistantTexts.length && e.state === 'done' && !bareStatus(trimmed)) {
        if (!promoted.some(p => p.text === trimmed)) {
          promoted.push({at: e.at, text: trimmed, summary: true})
        }
        return false
      }
      return true
    })
    return {...consoleParts(rows, data?.tools ?? [], showActiveCalls, data?.agent.provider), statusSummaries: promoted}
  }, [data?.events, data?.tools, data?.agent.provider, assistantTexts, prompt, showActiveCalls])

  const timeline = useMemo(
    () => buildTimeline(sent, parts, data?.replies, data?.messages, statusSummaries),
    [sent, parts, data?.replies, data?.messages, statusSummaries],
  )
  const fileChanges = useMemo(() => extractSessionChanges(data?.tools, t.cwd), [data?.tools, t.cwd])
  const lastUserAt = useMemo(() => {
    let latestAt = 0
    for (const item of timeline) if (item.kind === 'user' && item.at > latestAt) latestAt = item.at
    return latestAt
  }, [timeline])
  const inlineChanges = useMemo(
    () => (lastUserAt ? fileChanges.filter(f => !f.at || f.at >= lastUserAt) : fileChanges),
    [fileChanges, lastUserAt],
  )
  const changesInsertBefore = useMemo(
    () => inlineChangesInsertBefore(timeline, inlineChanges),
    [timeline, inlineChanges],
  )
  const sessionPlan = useMemo(() => extractSessionPlan(data?.tools), [data?.tools])
  const activeTurnStartMs = useMemo(() => {
    const activeTurn = data?.turn ?? t.turn
    const turnEvent = (data?.events ?? []).find(e => e.kind === 'status' && e.turn === activeTurn)
    const lastUser = [...(data?.messages ?? [])].reverse().find(m => m.role === 'user')
    return Math.max(turnEvent?.at ?? 0, lastUser?.at ?? 0)
  }, [data?.events, data?.messages, data?.turn, t.turn])
  const runningTasks = useMemo(
    () => extractRunningTasks(data?.tools, showActiveCalls, data?.agent.provider || t.agent || t.program, activeTurnStartMs),
    [data?.tools, showActiveCalls, data?.agent.provider, t.agent, t.program, activeTurnStartMs],
  )
  const openVaultNote = useMemo(
    () => space ? (path: string) => space.enter(space.walk.group.id, path) : undefined,
    [space],
  )
  const zedMachine = t.machine && t.machine !== 'local' ? t.machine : (serverMachine?.name || '')
  const machineOs = hosts.find(h => h.id === (t.machine || 'local'))?.device?.os ||
    agents.herdr?.machines?.find(m => (t.machine ? m.name === t.machine : m.local))?.os
  const zed = useZedTarget(zedMachine, machineOs, t.cwd)
  const projectZedHref = useMemo(() => t.cwd ? buildZedHref(t.cwd, {target: zed.target}) : '', [t.cwd, zed.target])
  const hasDialogue = timeline.some(item => item.kind === 'user' || item.kind === 'assistant')

  const step = data?.detail || (waiting ? row.message : '')
  const detail = !bareStatus(step) && step !== prompt &&
    !assistantTexts.some(text => text === step?.trim()) &&
    !(data?.messages ?? []).some(m => m.text.trim() === step?.trim()) &&
    !(data?.events ?? []).some(e => e.title === step)
    ? step
    : ''
  const fallbackMessage = row.message &&
    row.message !== prompt &&
    row.message !== detail &&
    !assistantTexts.some(text => text === row.message?.trim()) &&
    !(data?.messages ?? []).some(m => m.text.trim() === row.message?.trim())
    ? row.message
    : ''
  const toolsIssue = toolsNotice(data?.tools_issue)
  const hasTimelineContent = timeline.length > 0 || !!detail || !!fallbackMessage || !!prompt

  async function send(action: {text: string; images?: string[]} | {keys: string[]}) {
    if (!snapshot || sending) return false
    setSending(true)
    setReceipt(undefined)
    const sentItem = 'text' in action
      ? {
          id: `desktop-${Date.now()}-${sent.length}`,
          at: Date.now(),
          text: action.text.trim() ? action.text : (action.images?.length ? tr('附图 {0} 张', action.images.length) : ''),
          images: action.images?.length ? [...action.images] : undefined,
          pending: true,
          sentWhileWorking: working,
        }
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
  const contextInfo = useMemo(
    () => describeContextUsage(data?.context, usage?.tokens, usage?.model, cost),
    [data?.context, usage?.tokens, usage?.model, cost],
  )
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
  const latestReply = assistantTexts.at(-1) || statusSummaries.at(-1)?.text || fallbackMessage
  const taskPath = projects?.taskPaths?.get(row)
  const pendingCount = Number(permission) + Number(!!workflow?.approval)
  const contextCount = Number(!!taskPath) + Number(!!t.cwd) + Number(!!workflow)
  const meterPct = running && progress != null && progress > 0 && progress <= 100
    ? Math.round(progress)
    : undefined
  const modelLabel = contextInfo?.model || usage?.model || data?.agent.provider || t.agent || 'Agent'
  const cliProvider = normalizeCliProvider(data?.agent.provider || t.agent || t.program)
  const skillMachine = t.machine && t.machine !== 'local' ? t.machine : ''
  const skillCatalog = useQuery({
    queryKey: ['session-skills', skillMachine || 'local'],
    enabled: live && !offline && !ended && isAgentSession,
    staleTime: 60_000,
    retry: false,
    queryFn: () => agentApi.capabilityCatalog('skill', skillMachine),
  })
  const providerSkills = useMemo(() => {
    const map = skillCatalog.data
    if (!map) return []
    if (cliProvider && map[cliProvider]?.skills?.length) return map[cliProvider].skills
    if (!cliProvider || cliProvider === 'agy') {
      return [...new Set(Object.values(map).flatMap(entry => entry.skills ?? []))]
    }
    return []
  }, [skillCatalog.data, cliProvider])
  const cliTrigger = useMemo(() => (cmdDismissed ? null : detectCliTrigger(input)), [input, cmdDismissed])
  const activeCmdMode = cmdPicker ?? cliTrigger?.mode ?? null
  const cmdItems = useMemo(
    () => activeCmdMode ? buildCliCommandEntries(cliProvider, providerSkills, activeCmdMode, cmdPicker ? '' : cliTrigger?.query ?? '') : [],
    [activeCmdMode, cliProvider, providerSkills, cmdPicker, cliTrigger?.query],
  )
  const safeCmdIndex = cmdItems.length ? Math.min(cmdIndex, cmdItems.length - 1) : 0
  const showCmdMenu = !!activeCmdMode && isAgentSession && live && !ended && !permission && !workflow?.approval

  function chooseCliCommand(entry: CliCommandEntry) {
    const next = applyCliCommand(input, entry, cmdPicker ? null : cliTrigger)
    updateDraft({text: next})
    setCmdPicker(null)
    setCmdDismissed(true)
    setCmdIndex(0)
    requestAnimationFrame(() => {
      const el = messageField.current
      if (!el) return
      el.focus({preventScroll: true})
      el.setSelectionRange(next.length, next.length)
    })
  }

  const activeDeliveryUsers = working && isAgentSession && !ended && !offline
    ? timeline.filter((item): item is Extract<(typeof timeline)[number], {kind: 'user'}> =>
        item.kind === 'user' && !item.pending && (item.delivery === 'queued' || item.delivery === 'steered'))
    : []
  const queuedUsers = activeDeliveryUsers.filter(item => item.delivery === 'queued')
  const steeredUsers = activeDeliveryUsers.filter(item => item.delivery === 'steered')
  const deliveryList = queuedUsers.length > 0 ? queuedUsers : steeredUsers
  const showDeliveryList = deliveryOpen && deliveryList.length > 0
  const canImmediateSteer = cliProvider === 'agy' && queuedUsers.length > 0 && live && !ended && !offline && !permission && !workflow?.approval
  const deliveryPreview = deliveryList.at(-1)?.text.replace(/\s+/g, ' ').trim() || ''

  function handleComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (canImmediateSteer && event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'm') {
      event.preventDefault()
      if (!sending) void send({keys: ['alt+m']})
      return
    }
    if (!showCmdMenu) return
    if (event.key === 'Escape') {
      event.preventDefault()
      setCmdPicker(null)
      setCmdDismissed(true)
      return
    }
    if (!cmdItems.length) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setCmdIndex((safeCmdIndex + 1) % cmdItems.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setCmdIndex((safeCmdIndex - 1 + cmdItems.length) % cmdItems.length)
    } else if ((event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) || event.key === 'Tab') {
      event.preventDefault()
      chooseCliCommand(cmdItems[safeCmdIndex])
    }
  }
  const providerIcon = (() => {
    const p = (data?.agent.provider || t.agent || t.program || modelLabel || '').toLowerCase()
    if (p.includes('agy') || p.includes('gemini')) return 'gemini' as const
    if (p.includes('claude')) return 'claude' as const
    if (p.includes('codex') || p.includes('openai') || p.includes('gpt')) return 'codex' as const
    return 'terminal' as const
  })()
  const speakerLabel = (() => {
    const p = (data?.agent.provider || t.agent || '').toLowerCase()
    if (p === 'agy') return 'agy'
    if (p === 'codex') return 'Codex'
    if (p === 'claude') return 'Claude'
    if (p === 'gemini') return 'Gemini'
    return 'Agent'
  })()
  const shellOnlyCenter = !isAgentSession && canShowTerminal && splitTab === 'none'
  const toggleSplit = (next: Exclude<SplitTab, 'none'>) => setSplitTab(cur => cur === next ? 'none' : next)
  const onRefreshRef = useRef(onRefresh)
  onRefreshRef.current = onRefresh
  const wasAgentRef = useRef(isAgentSession)
  useEffect(() => {
    const wasAgent = wasAgentRef.current
    wasAgentRef.current = isAgentSession
    if (!wasAgent && isAgentSession && live && !ended) {
      setSplitTab(cur => cur === 'terminal' ? 'none' : cur)
      onRefreshRef.current()
      requestAnimationFrame(() => messageField.current?.focus({preventScroll: true}))
    }
  }, [isAgentSession, live, ended])
  const refetchInbox = inbox?.query.refetch
  useEffect(() => {
    if (!shellOnlyCenter || !live || offline || ended || !refetchInbox) return
    const timer = window.setInterval(() => { void refetchInbox({cancelRefetch: false}) }, 3000)
    return () => window.clearInterval(timer)
  }, [shellOnlyCenter, live, offline, ended, refetchInbox])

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
        {contextInfo ? <button type="button" className="si-meter ui-meta" title={contextInfo.detailLabel}
          aria-label={contextInfo.ariaLabel} onClick={() => toggleSplit('context')}>
          <ContextRing pct={contextInfo.pct} tone={contextInfo.tone} size={16}/>
          <span>{contextInfo.pairLabel}</span>
          {contextInfo.pct != null && <span className="si-meter-pct">{contextInfo.pct}%</span>}
        </button> : meterPct != null ? <span className="si-meter ui-meta">
          <ContextRing pct={meterPct} size={16}/>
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
          onClick={() => setSplitTab(v => v === 'none' ? (canOpenTerminal ? 'terminal' : 'context') : 'none')}>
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
          disabled={!canOpenTerminal} data-active={splitTab === 'terminal' || undefined} onClick={() => {
            if (!canShowTerminal && splitTab !== 'terminal') void openDirectoryShell(false)
            toggleSplit('terminal')
          }}>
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
          {canAttach ? <AttachedTerminal terminal={row.terminal} root={board.walk.root} fallbackGroupId={board.walk.group.id} autoFocus/> : <WatchTerminal row={row} end={end}/>}
        </div> : <div key={sessionKey} className="si-scroll" ref={setViewport} role="log" aria-label={tr('消息')}>
          <div className="si-log">
            {timeline.map((item, index) => <Fragment key={item.id}>
              {changesInsertBefore === index && inlineChanges.length > 0 && <SessionChanges mode="inline" changes={inlineChanges}
                vaultRoot={board.walk.root} cwd={t.cwd} zedTarget={zed.target} projectHref={projectZedHref}
                onOpenNote={openVaultNote} onOpenSplit={() => setSplitTab('changes')}/>}
              {item.kind === 'activity'
                ? (tracesCollapsed
                  ? <button type="button" className="si-trace-collapsed ui-meta" onClick={() => setTracesCollapsed(false)}>
                    {tr('已折叠 {0} 条执行记录', item.parts.length)}
                  </button>
                  : <ConsoleActivity parts={item.parts} activeId={activeId} terminal={() => setSplitTab('terminal')}
                    retry={snapshot && isAgentSession && !waiting && !working && !workflow?.approval && !sending ? text => send({text}) : undefined}/>)
                : <article data-role={item.kind}>
                  <header className="si-msg-head">
                    <span className="si-msg-role">{item.kind === 'user' ? tr('你') : item.summary ? tr('Agent 摘要') : speakerLabel}</span>
                    <time className="ui-meta" title={new Date(item.at).toLocaleString()}>{activityTime(item.at).slice(0, 5)}</time>
                    {item.kind === 'user' && (item.pending
                      ? <span className="si-pending-tag">{tr('发送中…')}</span>
                      : working && item.delivery === 'queued'
                        ? <span className="si-delivery-tag" data-delivery="queued">{tr('排队中')} · Queue</span>
                        : working && item.delivery === 'steered'
                          ? <span className="si-delivery-tag" data-delivery="steered">{tr('已切入')} · Steer</span>
                          : null)}
                  </header>
                  {item.kind === 'user'
                    ? <div className="si-user">{item.text}<ChatImageGallery images={item.images}/></div>
                    : <div className="si-assistant"><ConsoleMarkdown text={item.text} vaultRoot={board.walk.root} cwd={t.cwd} zedTarget={zed.target} onOpenNote={openVaultNote}/></div>}
                </article>}
            </Fragment>)}
            {changesInsertBefore === timeline.length && inlineChanges.length > 0 && <SessionChanges mode="inline" changes={inlineChanges}
              vaultRoot={board.walk.root} cwd={t.cwd} zedTarget={zed.target} projectHref={projectZedHref}
              onOpenNote={openVaultNote} onOpenSplit={() => setSplitTab('changes')}/>}
            {fallbackMessage && !hasDialogue && <div className="si-topic-note">
              <span className="si-topic-label">{tr('会话主题')}</span>
              <ConsoleMarkdown text={fallbackMessage} vaultRoot={board.walk.root} cwd={t.cwd} zedTarget={zed.target} onOpenNote={openVaultNote}/>
            </div>}
            {detail && (!hasDialogue || waiting) && <div className="si-topic-note">
              <span className="si-topic-label">{tr('当前状态')}</span>
              <ConsoleMarkdown text={displayIdentity(detail)} vaultRoot={board.walk.root} cwd={t.cwd} zedTarget={zed.target} onOpenNote={openVaultNote}/>
            </div>}
            {!offline && toolsIssue && !(data?.tools_issue === 'unidentified' && !hasTimelineContent) && <p>{toolsIssue}</p>}
            {!hasTimelineContent && <p>{offline ? tr('离线') : exec.isPending ? tr('正在读取执行状态…') : tr('暂无对话记录，可直接发消息开始，或切换到终端查看当前画面。')}</p>}
            {ended && <p role="status">{tr('终端已断开')}</p>}
            {!pinned && <button className="si-jump" type="button" onClick={jump}>{tr('回到最新消息')}</button>}
          </div>
        </div>}

        <div className="si-bottom" ref={bottomRef}>
          {sessionPlan && <SessionSteps plan={sessionPlan} live={running}/>}
          {runningTasks.length > 0 && <SessionBackgroundTasks tasks={runningTasks} onInspect={canShowTerminal ? () => setSplitTab('terminal') : undefined}/>}
          {workflow?.approval}
          {mismatch && <span role="alert">{tr('终端已变化，请刷新后重试')}</span>}
          {exec.isError && live && !offline && <button type="button" className="si-retry-btn" onClick={() => void exec.refetch()}>{tr('无法刷新会话状态')} · {tr('重试')}</button>}
          <DecisionInbox key={sessionKey} decisions={permission ? [decision] : []} disabled={sending || !verified}
            onDecide={(_, approve) => !!verified && send({keys: [approve ? 'y' : 'n', 'enter']})}/>
          {permission && !verified && <span role="status">{tr('授权请求尚未核实，请刷新后重试。')}</span>}
          {!offline && receipt?.error && <span role="alert">{receipt.text}</span>}
          {live && !ended && isAgentSession && !shellOnlyCenter && working && !permission && !workflow?.approval && (
            queuedUsers.length > 0 ? <div className="si-delivery-strip" data-delivery="queued" role="status">
              <div className="si-delivery-head">
                <button type="button" className="si-delivery-toggle" aria-expanded={showDeliveryList}
                  onClick={() => setDeliveryOpen(v => !v)}>
                  <span className="si-delivery-label ui-meta">
                    {queuedUsers.length > 1 ? tr('排队中 ({0})', queuedUsers.length) : tr('排队中')} · Queue
                  </span>
                  {!showDeliveryList && <span className="si-delivery-text" title={deliveryPreview}>{deliveryPreview}</span>}
                  <span className="si-delivery-caret ui-meta" aria-hidden="true">{showDeliveryList ? '▾' : '▸'}</span>
                </button>
                {canImmediateSteer && <button type="button" className="si-delivery-action ui-meta" disabled={sending || !snapshot}
                  onClick={() => void send({keys: ['alt+m']})} title={tr('立即切入当前轮 (Alt+M)')}>
                  {tr('立即切入')} · Alt+M
                </button>}
              </div>
              {showDeliveryList && <ol className="si-delivery-list">
                {queuedUsers.map((item, idx) => <li key={item.id} className="si-delivery-item">
                  <span className="si-delivery-item-meta ui-meta">#{idx + 1} · {activityTime(item.at).slice(0, 5)}</span>
                  <div className="si-delivery-item-text">{item.text}</div>
                  {item.images?.length ? <ChatImageGallery images={item.images}/> : null}
                </li>)}
              </ol>}
            </div> : steeredUsers.length > 0 ? <div className="si-delivery-strip" data-delivery="steered" role="status">
              <div className="si-delivery-head">
                <button type="button" className="si-delivery-toggle" aria-expanded={showDeliveryList}
                  onClick={() => setDeliveryOpen(v => !v)}>
                  <span className="si-delivery-label ui-meta">{tr('已切入')} · Steer</span>
                  {!showDeliveryList && <span className="si-delivery-text" title={deliveryPreview}>{deliveryPreview}</span>}
                  <span className="si-delivery-caret ui-meta" aria-hidden="true">{showDeliveryList ? '▾' : '▸'}</span>
                </button>
              </div>
              {showDeliveryList && <ol className="si-delivery-list">
                {steeredUsers.map((item, idx) => <li key={item.id} className="si-delivery-item">
                  <span className="si-delivery-item-meta ui-meta">#{idx + 1} · {activityTime(item.at).slice(0, 5)}</span>
                  <div className="si-delivery-item-text">{item.text}</div>
                  {item.images?.length ? <ChatImageGallery images={item.images}/> : null}
                </li>)}
              </ol>}
            </div> : input.trim().length > 0 ? <div className="si-delivery-strip" data-delivery="hint" role="status">
              <span className="si-delivery-label ui-meta">
                {cliProvider === 'codex' ? tr('运行中 · 发送后将切入当前轮 (Steer)') : tr('运行中 · 发送后将进入队列 (Queue)')}
              </span>
            </div> : null
          )}
          {live && !ended && !(shellOnlyCenter && canAttach) && <>
            <div className="si-compose-wrap">
              {showCmdMenu && activeCmdMode && <SessionCommandMenu
                items={cmdItems}
                selectedIndex={safeCmdIndex}
                mode={activeCmdMode}
                loading={skillCatalog.isPending}
                onHover={setCmdIndex}
                onSelect={chooseCliCommand}
              />}
              <Composer ref={messageField} className="si-compose"
                aria-label={tr('输入消息')} sendLabel={tr('发送')} value={input} pending={sending} images={images}
                onImages={images?.length || (isAgentSession && !shellOnlyCenter && !permission && !waiting) ? images => updateDraft({images}) : undefined}
                placeholder={shellOnlyCenter ? tr('输入命令') : tr('给 Agent 发消息')}
                blocked={!!workflow?.approval || permission || !snapshot || (!!images?.length && (waiting || shellOnlyCenter))}
                onEdit={text => { setCmdDismissed(false); setCmdPicker(null); setCmdIndex(0); updateDraft({text}) }}
                onKeyDown={handleComposerKeyDown}
                onSend={submitText}
                tools={camera => <TerminalKeys camera={camera} locked={!snapshot || sending} blocked={!snapshot || sending || !!workflow?.approval} send={key => void send({keys: [key]})} />}/>
            </div>
            <div className="si-composer-bar">
              <div className="si-composer-tools">
                {isAgentSession && !shellOnlyCenter && <button type="button" className="ui-meta"
                  data-active={activeCmdMode === 'slash' || undefined}
                  title={tr('常用指令')} aria-label={tr('常用指令')}
                  onClick={() => { setCmdDismissed(false); setCmdIndex(0); setCmdPicker(cur => cur === 'slash' ? null : 'slash') }}>/</button>}
                {isAgentSession && !shellOnlyCenter && <button type="button"
                  data-active={activeCmdMode === 'skill' || undefined}
                  title={tr('可用 Skill')}
                  onClick={() => { setCmdDismissed(false); setCmdIndex(0); setCmdPicker(cur => cur === 'skill' ? null : 'skill') }}>
                  {providerSkills.length > 0 ? `Skill · ${providerSkills.length}` : 'Skill'}
                </button>}
                <button type="button" data-active={splitTab === 'terminal' || undefined} disabled={!canOpenTerminal}
                  onClick={() => {
                    if (!canShowTerminal && splitTab !== 'terminal') void openDirectoryShell(false)
                    toggleSplit('terminal')
                  }}>{tr('终端')}</button>
                {fileChanges.length > 0 && <button type="button" data-active={splitTab === 'changes' || undefined}
                  onClick={() => toggleSplit('changes')}>{tr('变更')} · {fileChanges.length}</button>}
                <button type="button" data-active={splitTab === 'context' || undefined}
                  onClick={() => toggleSplit('context')}>{tr('上下文')}</button>
                {space && inbox && pick && peers.length > 0 && <button type="button" data-active={splitTab === 'compare' || undefined}
                  onClick={() => toggleSplit('compare')}>{tr('对比')}</button>}
                {space && inbox && pick && <button type="button" data-active={splitTab === 'handoff' || undefined}
                  onClick={() => toggleSplit('handoff')}>{tr('换模型')}</button>}
              </div>
              <div className="si-composer-meta">
                {t.cwd && (projectZedHref
                  ? <a href={projectZedHref} className="ui-meta si-cwd-hint si-cwd-zed" title={t.cwd}>{displayIdentity(t.cwd)}</a>
                  : <code className="ui-meta si-cwd-hint" title={t.cwd}>{displayIdentity(t.cwd)}</code>)}
                <span className="si-provider-icon" role="img" aria-label={modelLabel} title={modelLabel} data-provider={providerIcon}>
                  <Icon name={providerIcon}/>
                </span>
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
          <button type="button" role="tab" aria-selected={splitTab === 'terminal'} disabled={!canOpenTerminal}
            onClick={() => {
              if (!canShowTerminal) void openDirectoryShell(false)
              setSplitTab('terminal')
            }}>{tr('终端')}</button>
          {fileChanges.length > 0 && <button type="button" role="tab" aria-selected={splitTab === 'changes'}
            onClick={() => setSplitTab('changes')}>{tr('变更')}</button>}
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
            <div className="si-term-bar">
              <div className="si-term-modes" role="group" aria-label={tr('终端')}>
                <button type="button" data-active={termMode === 'shell' || undefined} disabled={offline}
                  onClick={() => void openDirectoryShell(false)}>{tr('目录终端')}</button>
                <button type="button" data-active={termMode === 'agent' || undefined} disabled={!canShowTerminal}
                  onClick={() => setTermMode('agent')}>{tr('Agent 终端')}</button>
              </div>
              <div className="si-term-end">
                {cwdShort && <code className="ui-meta" title={t.cwd}>{cwdShort}</code>}
                <button type="button" disabled={spawningShell || offline}
                  onClick={() => void openDirectoryShell(true)}>{tr('新建终端')}</button>
              </div>
            </div>
            {termMode === 'shell' ? (
              spawningShell ? <p className="si-split-empty" role="status">{tr('正在打开目录终端…')}</p>
              : shellError ? <p className="si-split-empty" role="alert">{shellError}</p>
              : companionShell ? <AttachedTerminal key={companionShell.address} terminal={companionShell}
                  root={board.walk.root} fallbackGroupId={board.walk.group.id} autoFocus/>
              : <p className="si-split-empty" role="status">{tr('正在打开目录终端…')}</p>
            ) : canShowTerminal ? (canAttach
              ? <AttachedTerminal terminal={row.terminal} root={board.walk.root} fallbackGroupId={board.walk.group.id}/>
              : <WatchTerminal row={row} end={end}/>)
              : <p className="si-split-empty">{tr('终端已断开')}</p>}
          </div>}
          {splitTab === 'changes' && <SessionChanges mode="pane" changes={fileChanges}
            vaultRoot={board.walk.root} cwd={t.cwd} zedTarget={zed.target} projectHref={projectZedHref} onOpenNote={openVaultNote}/>}
          {splitTab === 'context' && <SessionContextPane root={board.walk.root} cwd={t.cwd} machine={machineLabel}
            machineKey={zed.machineKey} zedTarget={zed.target} onUpdateZed={zed.update} projectZedHref={projectZedHref}
            model={modelLabel} contextInfo={contextInfo} taskPath={taskPath} links={links} onOpenNote={openVaultNote}/>}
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

function SessionContextPane({root, cwd, machine, machineKey, zedTarget, onUpdateZed, projectZedHref, model, contextInfo, taskPath, links, onOpenNote}: {
  root: string
  cwd?: string
  machine: string
  machineKey: string
  zedTarget: ZedTarget
  onUpdateZed: (next: ZedHostConfig | null) => void
  projectZedHref: string
  model: string
  contextInfo?: ContextMeterInfo
  taskPath?: string
  links: ReactNode
  onOpenNote?: (path: string) => void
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
      {contextInfo && <div><dt>{tr('上下文')}</dt><dd className="si-context-meter">
        <ContextRing pct={contextInfo.pct} tone={contextInfo.tone} size={15}/>
        <code className="ui-meta">
          {contextInfo.pairLabel}{contextInfo.pct != null ? ` (${contextInfo.pct}%)` : ''}
          {contextInfo.remainingLabel ? ` · ${tr('剩余 {0}', contextInfo.remainingLabel)}` : ''}
        </code>
      </dd></div>}
      {cwd && <div><dt>{tr('目录')}</dt><dd><PathLabel path={cwd}/></dd></div>}
      {taskPath && <div><dt>{tr('任务')}</dt><dd><PathLabel path={taskPath}/></dd></div>}
      {cwd && <div className="si-zed-row">
        <dt>{tr('Zed 联动')}</dt>
        <dd className="si-zed-controls">
          {machineKey && <>
            <button type="button" className="si-zed-mode" data-active={zedTarget.mode === 'ssh' || undefined}
              onClick={() => onUpdateZed({mode: 'ssh', sshHost: zedTarget.sshHost || machineKey})}>{tr('SSH 远程')}</button>
            <button type="button" className="si-zed-mode" data-active={zedTarget.mode === 'local' || undefined}
              onClick={() => onUpdateZed({mode: 'local'})}>{tr('本机路径')}</button>
            {zedTarget.mode === 'ssh' && <input className="si-zed-input ui-meta" value={zedTarget.sshHost ?? machineKey}
              spellCheck={false} placeholder={tr('SSH 主机别名')} aria-label={tr('SSH 主机别名')}
              onChange={e => onUpdateZed({mode: 'ssh', sshHost: e.target.value})}/>}
          </>}
          {projectZedHref && <a href={projectZedHref} className="si-zed-open ui-meta" title={projectZedHref}>
            {tr('在 Zed 打开项目')} ↗
          </a>}
        </dd>
      </div>}
    </dl>
    <div className="si-context-links">{links}</div>
    {taskPath ? (note.isPending ? <p className="si-split-empty" role="status">{tr('正在读取…')}</p>
      : note.data?.content ? <div className="si-context-doc"><ConsoleMarkdown text={note.data.content} vaultRoot={root} cwd={cwd} zedTarget={zedTarget} onOpenNote={onOpenNote}/></div>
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
export function AttachedTerminal({terminal, root, fallbackGroupId, autoFocus}: {
  terminal: HerdrTerminal
  root: string
  fallbackGroupId?: string
  autoFocus?: boolean
}) {
  const {address, group_id} = terminal
  const targetGroup = group_id || fallbackGroupId
  const [session, setSession] = useState<{id: string; generation: number}>()
  const [error, setError] = useState('')
  useEffect(() => {
    const id = 'cterm-' + Array.from(crypto.getRandomValues(new Uint32Array(3))).join('-')
    let disposed = false
    let attached = false
    const detach = () => {void agentApi.close(id).catch(() => {})}
    void agentApi.start({card_id: id, provider: 'herdr:terminal', vault_root: root, group_id: targetGroup, terminal: address}).then(info => {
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
  }, [root, targetGroup, address])
  return session ? <HerdrScreen id={session.id} generation={session.generation} live={terminal} autoFocus={autoFocus}/>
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
.si-meter { display:inline-flex; align-items:center; gap:5px; height:28px; padding:0 8px; border-radius:var(--aui-radius-sm); color:var(--aui-nav); white-space:nowrap }
.si-meter:hover { background:var(--aui-row-hover); color:var(--aui-ink) }
.si-meter-pct { color:var(--aui-muted) }
.si-context-meter { display:inline-flex; align-items:center; gap:6px; flex-wrap:wrap }
.ctx-ring { width:16px; height:16px; flex:none; color:var(--aui-muted) }
.ctx-ring[data-tone=warn] { color:var(--aui-warning) }
.ctx-ring[data-tone=danger] { color:var(--aui-danger) }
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
.si-log article[data-role=user] { max-width:78%; align-self:flex-end; display:flex; flex-direction:column; align-items:flex-end; gap:5px }
.si-log article[data-role=assistant] { align-self:stretch; display:flex; flex-direction:column; gap:6px; min-width:0 }
.si-msg-head { display:flex; align-items:baseline; gap:8px; font-size:var(--aui-text-xs); color:var(--aui-muted); line-height:1.3 }
.si-msg-role { font-weight:500; color:var(--aui-nav) }
.si-user { white-space:pre-wrap; background:var(--ui-si-bubble); border-radius:var(--aui-radius-lg); padding:11px 16px; font-size:var(--aui-text-base); line-height:1.65; color:var(--aui-ink) }
.si-assistant { color:var(--aui-ink); min-width:0 }
.si-pending-tag { font-size:var(--aui-text-xs); color:var(--aui-muted) }
.si-delivery-tag { font:500 var(--aui-text-xs)/1.3 var(--font-mono); font-variant-numeric:tabular-nums; color:var(--aui-muted) }
.si-delivery-tag[data-delivery=queued] { color:var(--ui-al-amber-ink) }
.si-delivery-tag[data-delivery=steered] { color:var(--wuwei-accent) }
.si-delivery-strip { display:flex; flex-direction:column; gap:6px; min-width:0; padding:4px 0 4px 10px; border-inline-start:2px solid var(--ui-si-rail); font-size:var(--aui-text-xs); color:var(--aui-muted) }
.si-delivery-strip[data-delivery=queued] { border-inline-start-color:var(--ui-al-amber-ink) }
.si-delivery-strip[data-delivery=steered] { border-inline-start-color:var(--wuwei-accent) }
.si-delivery-head { display:flex; align-items:center; gap:8px; min-width:0 }
.si-delivery-toggle { display:flex; align-items:center; gap:8px; flex:1; min-width:0; padding:2px 4px 2px 0; border-radius:var(--aui-radius-sm); text-align:left; color:inherit }
.si-delivery-toggle:hover { background:var(--aui-row-hover) }
.si-delivery-label { flex:none; font-weight:500; white-space:nowrap }
.si-delivery-strip[data-delivery=queued] .si-delivery-label { color:var(--ui-al-amber-ink) }
.si-delivery-strip[data-delivery=steered] .si-delivery-label { color:var(--wuwei-accent) }
.si-delivery-text { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--aui-ink) }
.si-delivery-caret { flex:none; margin-inline-start:auto; color:var(--aui-muted) }
.si-delivery-action { flex:none; height:24px; padding:0 8px; border-radius:var(--aui-radius-sm); background:var(--aui-control); color:var(--aui-ink); white-space:nowrap }
.si-delivery-action:enabled:hover { background:var(--aui-row-hover) }
.si-delivery-action:disabled { opacity:.45; cursor:default }
.si-delivery-list { margin:0; padding:0; list-style:none; display:flex; flex-direction:column; gap:6px; max-height:140px; overflow:auto; overscroll-behavior:contain }
.si-delivery-item { display:flex; flex-direction:column; gap:2px; min-width:0 }
.si-delivery-item-meta { color:var(--aui-muted) }
.si-delivery-item-text { white-space:pre-wrap; overflow-wrap:anywhere; line-height:1.5; color:var(--aui-ink); user-select:text }
.si-topic-note { display:flex; flex-direction:column; gap:4px; padding-inline-start:12px; border-inline-start:2px solid var(--ui-si-rail); color:var(--aui-muted); font-size:var(--aui-text-sm) }
.si-topic-label { font-size:var(--aui-text-xs); font-weight:500; color:var(--aui-muted) }
.si-log :is(h1,h2,h3,h4,h5,h6,b,strong) { font-size:var(--aui-text-base); font-weight:600 }
.si-log :is(code,pre) { font-size:var(--aui-text-xs); overflow:auto; border:none }
.si-log .console-activity { margin:0; border-inline-start:2px solid var(--ui-si-rail); padding-inline-start:14px }
.si-trace-collapsed { align-self:flex-start; padding:4px 10px; border-radius:var(--aui-radius-sm); background:var(--aui-control); color:var(--aui-muted) }
.si-trace-collapsed:hover { color:var(--aui-ink) }
.si-log > p { color:var(--aui-muted) }
.si-jump { position:sticky; bottom:8px; align-self:center; padding:4px 12px; border-radius:var(--aui-radius); background:var(--aui-panel); color:var(--aui-ink); font-size:var(--aui-text-xs); box-shadow:var(--aui-shadow-paper) }

/* Two-Layer Quiet Bottom Composer */
.si-bottom { position:relative; gap:10px; flex:none }
.si-bottom:not(:empty) { padding:4px 0 16px; overflow:visible }
.si-compose-wrap { position:relative; min-width:0 }
.si-retry-btn { align-self:center; padding:4px 10px; border-radius:var(--aui-radius-sm); font-size:var(--aui-text-xs); color:var(--aui-muted) }
.si-retry-btn:hover { background:var(--aui-row-hover); color:var(--aui-ink) }
.si-compose { background:var(--ui-si-compose); border-color:transparent; box-shadow:none }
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
.si-composer-meta code,.si-composer-meta a { color:var(--aui-muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.si-cwd-hint { max-width:220px }
.si-cwd-zed { text-decoration:none; border-radius:var(--aui-radius-sm); padding:2px 4px }
.si-cwd-zed:hover { background:var(--aui-row-hover); color:var(--aui-ink) }
.si-provider-icon { display:inline-flex; align-items:center; justify-content:center; width:22px; height:22px; flex:none; color:var(--aui-muted) }
.si-provider-icon .icon { width:15px; height:15px }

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
.si-context-meta > div { display:grid; grid-template-columns:56px minmax(0,1fr); align-items:center; gap:8px }
.si-context-meta dt { color:var(--aui-muted) }
.si-context-meta dd { margin:0; min-width:0 }
.si-zed-row { align-items:start }
.si-zed-controls { display:flex; flex-wrap:wrap; align-items:center; gap:6px }
.si-zed-mode { height:24px; padding:0 8px; border-radius:var(--aui-radius-sm); font-size:var(--aui-text-xs); color:var(--aui-muted) }
.si-zed-mode:hover { background:var(--aui-row-hover); color:var(--aui-ink) }
.si-zed-mode[data-active=true] { background:var(--aui-control); color:var(--aui-ink); font-weight:500 }
.si-zed-input { width:136px; height:26px; padding:0 8px; border:1px solid var(--aui-border); border-radius:var(--aui-radius-sm); background:var(--aui-surface); color:var(--aui-ink); font:var(--aui-text-xs)/1.5 var(--font-mono); font-variant-numeric:tabular-nums }
.si-zed-open { color:var(--aui-nav); text-decoration:none; padding:2px 6px; border-radius:var(--aui-radius-sm) }
.si-zed-open:hover { background:var(--aui-row-hover); color:var(--aui-ink) }
.si-context-links { display:flex; flex-wrap:wrap; gap:6px }
.si-context-doc { padding-top:8px; font-size:var(--aui-text-sm); line-height:var(--aui-leading); user-select:text }

/* Terminal Styling inside Split or Center */
.si-term-bar { display:flex; align-items:center; justify-content:space-between; gap:8px; height:36px; padding:0 10px; flex:none; border-bottom:1px solid var(--aui-border); background:var(--aui-surface) }
.si-term-modes,.si-term-end { display:flex; align-items:center; gap:4px; min-width:0 }
.si-term-bar button { height:24px; padding:0 8px; border-radius:var(--aui-radius-sm); font-size:var(--aui-text-xs); color:var(--aui-muted); white-space:nowrap }
.si-term-bar button:enabled:hover { background:var(--aui-row-hover); color:var(--aui-ink) }
.si-term-bar button[data-active=true] { background:var(--aui-control); color:var(--aui-ink); font-weight:500 }
.si-term-bar button:disabled { opacity:.4; cursor:default }
.si-term-end code { color:var(--aui-muted); max-width:120px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.si-pty .herdr-info { height:34px; font-variant-numeric:tabular-nums }
.si-pty .herdr-info button { border-radius:var(--aui-radius) }
.si-pty .herdr-info button[aria-pressed=true] { color:inherit; background:var(--aui-terminal-hover) }
.si-pty .herdr-info button[data-pending=true]::before { width:6px; height:6px; background:var(--aui-success) }
.si-pty .mobile-screen { flex:1; min-height:0; overflow:auto; background:var(--aui-ansi-background); color:var(--aui-ansi-foreground) }

@container session (max-width:860px) {
  .si-split-pane { position:absolute; inset:0 0 0 auto; width:min(420px,100%); z-index:6; box-shadow:var(--aui-shadow-popover) }
}
@container session (max-width:640px) {
  .si-topbar { gap:6px; padding:0 8px }
  .si-rail-left,.si-rail-right,.si-cwd-hint,.si-workspace-inline { display:none }
  .si-log,.si-bottom { width:calc(100% - 28px) }
  .si-composer-bar { flex-wrap:nowrap; gap:6px }
  .si-composer-tools { flex:1; flex-wrap:nowrap; overflow-x:auto; scrollbar-width:none; white-space:nowrap }
  .si-composer-tools button { flex:none }
  .si-composer-meta { flex:none; max-width:none }
}
`
